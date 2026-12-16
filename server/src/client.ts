/**
 * Ascender Parent Portal client.
 *
 * - Logs in with a form POST (CSRF token from the login page + session cookie).
 * - Keeps the session cookies and student roster in ASCENDER_CACHE_FILE (mode 0600).
 * - Student selection is server-side session state, so every multi-student operation runs under one
 *   mutex: select student A, read, select student B, read. Concurrent tool calls queue behind it.
 * - A redirect to the login page means the session expired: log in again once and retry.
 * - Read-only: the only POST is the login.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { HttpSession, type StoredCookie } from "./http.js";
import { AscenderError, HttpError, ParseError, registerSecret } from "./errors.js";
import { extractCsrf, isLoginPage, parseRoster, type RosterEntry } from "./parse.js";
import { parsePortalUrl, PORTAL_URL_HINT } from "./district.js";

export interface ClientConfig {
  username?: string;
  password?: string;
  districtId?: string;
  baseUrl: string;
  cacheFile?: string;
  /** Problem found while reading the configuration; reported on the first tool call. */
  configError?: string;
  timeoutMs?: number;
  minDelayMs?: number;
  fetchImpl?: typeof fetch;
}

const trim = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

/**
 * Reads configuration from the environment.
 * ASCENDER_PORTAL_URL is the district's Parent Portal login link; the host and district id are read from it.
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ClientConfig {
  const cfg: ClientConfig = {
    username: trim(env.ASCENDER_USERNAME),
    password: env.ASCENDER_PASSWORD || undefined,
    baseUrl: "",
    cacheFile: trim(env.ASCENDER_CACHE_FILE),
    timeoutMs: env.ASCENDER_TIMEOUT_MS ? Number(env.ASCENDER_TIMEOUT_MS) : undefined,
    minDelayMs: env.ASCENDER_MIN_DELAY_MS ? Number(env.ASCENDER_MIN_DELAY_MS) : undefined,
  };
  const portalUrl = trim(env.ASCENDER_PORTAL_URL);
  if (!portalUrl) {
    cfg.configError =
      "ASCENDER_PORTAL_URL is not set." +
      " Ascender serves each district from its own numbered host, and the portal will not log you in without the district id. ASCENDER_DISTRICT_ID and ASCENDER_BASE_URL from earlier versions are no longer used.";
  } else {
    try {
      const p = parsePortalUrl(portalUrl);
      cfg.baseUrl = p.baseUrl;
      cfg.districtId = p.districtId;
    } catch (e: any) {
      cfg.configError = e?.message || "ASCENDER_PORTAL_URL could not be read.";
    }
  }
  return cfg;
}

export interface Student extends RosterEntry {
  index: number;
}

interface CacheData {
  version: 1;
  baseUrl: string;
  districtId: string | null;
  cookies: StoredCookie[];
  roster: RosterEntry[];
  savedAt: string;
}

const LOGIN_BACKOFF_MS = 5 * 60 * 1000;

export class AscenderClient {
  readonly http: HttpSession;
  private roster: Student[] | null = null;
  private loggedIn = false;
  private chain: Promise<unknown> = Promise.resolve();
  private lastLoginFailure: { at: number; error: AscenderError } | null = null;
  private relogins = 0;
  logins = 0;

  constructor(readonly cfg: ClientConfig) {
    registerSecret(cfg.password);
    registerSecret(cfg.username);
    this.http = new HttpSession(cfg.baseUrl, { timeoutMs: cfg.timeoutMs ?? 30000, minDelayMs: cfg.minDelayMs ?? 350, fetchImpl: cfg.fetchImpl });
    this.loadCache();
  }

  get districtQuery(): string {
    return this.cfg.districtId ? "?distid=" + encodeURIComponent(this.cfg.districtId) : "";
  }

  // ---------- cache ----------
  private loadCache() {
    if (!this.cfg.cacheFile || !existsSync(this.cfg.cacheFile)) return;
    try {
      const c = JSON.parse(readFileSync(this.cfg.cacheFile, "utf8")) as CacheData;
      if (c.baseUrl !== this.cfg.baseUrl) return;
      if ((c.districtId || null) !== (this.cfg.districtId || null)) return;
      this.http.importCookies(c.cookies);
      if (Array.isArray(c.roster) && c.roster.length) this.roster = c.roster.map((r, index) => ({ ...r, index }));
    } catch {
      /* ignore an unreadable cache */
    }
  }
  private saveCache() {
    if (!this.cfg.cacheFile) return;
    const data: CacheData = {
      version: 1,
      baseUrl: this.cfg.baseUrl,
      districtId: this.cfg.districtId || null,
      cookies: this.http.exportCookies(),
      roster: (this.roster || []).map(({ id, name }) => ({ id, name })),
      savedAt: new Date().toISOString(),
    };
    try {
      mkdirSync(dirname(this.cfg.cacheFile), { recursive: true, mode: 0o700 });
      const tmp = this.cfg.cacheFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.cfg.cacheFile);
      chmodSync(this.cfg.cacheFile, 0o600);
    } catch {
      /* cache is best-effort */
    }
  }

  // ---------- mutex ----------
  /** Runs fn with exclusive access to the portal session (student selection is session state). */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  // ---------- auth ----------
  async login(): Promise<void> {
    if (this.cfg.configError) {
      throw new AscenderError(this.cfg.configError, "config_missing", "configuration", PORTAL_URL_HINT);
    }
    if (!this.cfg.username || !this.cfg.password) {
      throw new AscenderError("ASCENDER_USERNAME and ASCENDER_PASSWORD must be set.", "credential_missing", "login", "Set ASCENDER_USERNAME and ASCENDER_PASSWORD in the server environment.");
    }
    if (!this.cfg.districtId) {
      throw new AscenderError("No district is configured.", "config_missing", "login", PORTAL_URL_HINT);
    }
    if (this.lastLoginFailure && Date.now() - this.lastLoginFailure.at < LOGIN_BACKOFF_MS) {
      throw new AscenderError("Login failed recently (" + this.lastLoginFailure.error.message + "); not retrying for 5 minutes.", "login_backoff", "login", this.lastLoginFailure.error.fix);
    }
    this.http.clearCookies();
    const page = await this.http.getFollow("/ParentPortal/login" + this.districtQuery);
    if (page.status === 200 && /login\.invalidDistid/.test(page.body)) {
      throw new AscenderError(
        "The portal host " + this.cfg.baseUrl + " does not serve district id " + this.cfg.districtId + ".",
        "config_missing",
        "login",
        "The host and district in ASCENDER_PORTAL_URL do not match. " + PORTAL_URL_HINT,
      );
    }
    const csrf = extractCsrf(page.body);
    if (!csrf) throw new ParseError("Could not find the CSRF token on the login page (HTTP " + page.status + ").", "login");
    registerSecret(csrf);
    const res = await this.http.request("POST", "/ParentPortal/loginPP", {
      form: { username: this.cfg.username, password: this.cfg.password, _csrf: csrf },
      referer: "/ParentPortal/login" + this.districtQuery,
    });
    this.logins++;
    const loc = res.location || "";
    const failed = res.status >= 400 || (res.status >= 300 && res.status < 400 && /\/login/i.test(loc)) || (res.status === 200 && isLoginPage(res.body));
    if (failed) {
      const err = new AscenderError("Login was not accepted (HTTP " + res.status + ").", "credential_rejected", "login", "Check ASCENDER_USERNAME and ASCENDER_PASSWORD, and that ASCENDER_PORTAL_URL is your district's Parent Portal login link.");
      this.lastLoginFailure = { at: Date.now(), error: err };
      throw err;
    }
    let home;
    if (res.status >= 300 && res.status < 400 && loc) home = await this.http.getFollow(loc);
    else home = { ...res, redirectedToLogin: false };
    if (home.redirectedToLogin || isLoginPage(home.body) || !/\/ParentPortal\/home/.test(new URL(home.url).pathname)) {
      const err = new AscenderError("Login did not reach the home page (HTTP " + home.status + ").", "credential_rejected", "login", "Check ASCENDER_USERNAME and ASCENDER_PASSWORD, and that ASCENDER_PORTAL_URL is your district's Parent Portal login link.");
      this.lastLoginFailure = { at: Date.now(), error: err };
      throw err;
    }
    this.lastLoginFailure = null;
    this.loggedIn = true;
    const roster = parseRoster(home.body);
    if (roster.length) this.roster = roster.map((r, index) => ({ ...r, index }));
    this.saveCache();
  }

  private expired(res: { status: number; redirectedToLogin: boolean; body: string; url: string }): boolean {
    return res.redirectedToLogin || res.status === 401 || (res.status === 200 && isLoginPage(res.body));
  }

  /** Authenticated GET. Retries once after a fresh login when the session has expired. */
  async get(path: string, xhr = false): Promise<{ body: string; status: number; contentType: string }> {
    if (!this.loggedIn && !this.http.hasSessionCookie()) await this.login();
    let res = await this.http.getFollow(path, { xhr });
    if (this.expired(res)) {
      this.loggedIn = false;
      this.relogins++;
      await this.login();
      res = await this.http.getFollow(path, { xhr });
      if (this.expired(res)) throw new AscenderError("Session expired again right after logging in.", "session_expired", "GET " + path.split("?")[0]);
    }
    this.loggedIn = true;
    if (res.status === 404) throw new HttpError("HTTP 404 for " + path.split("?")[0], 404, "GET " + path.split("?")[0], "not_found");
    if (res.status >= 400) throw new HttpError("HTTP " + res.status + " for " + path.split("?")[0], res.status);
    return { body: res.body, status: res.status, contentType: res.headers.get("content-type") || "" };
  }

  async getJson(path: string): Promise<any> {
    const r = await this.get(path, true);
    const t = r.body.trim();
    if (!t.startsWith("{") && !t.startsWith("[")) throw new ParseError("Expected JSON from " + path.split("?")[0], "GET " + path.split("?")[0]);
    try {
      return JSON.parse(t);
    } catch {
      throw new ParseError("Invalid JSON from " + path.split("?")[0], "GET " + path.split("?")[0]);
    }
  }

  stats() {
    return { requests: this.http.requests, logins: this.logins, relogins: this.relogins };
  }

  // ---------- roster / selection ----------
  async getRoster(refresh = false): Promise<Student[]> {
    if (this.roster && !refresh) return this.roster;
    const home = await this.get("/ParentPortal/home");
    const roster = parseRoster(home.body);
    if (!roster.length) throw new ParseError("No students found on the home page.", "list students");
    this.roster = roster.map((r, index) => ({ ...r, index }));
    this.saveCache();
    return this.roster;
  }

  /** Selects a student in the portal session. GET /home/summary/{id} both selects and returns the summary JSON. */
  async selectStudent(s: Student): Promise<any> {
    return this.getJson("/ParentPortal/home/summary/" + encodeURIComponent(s.id));
  }

  /**
   * Runs fn once per student, in roster order, with that student selected. Must be called inside run().
   * A failure for one student is recorded for that student instead of failing the whole call.
   */
  async forEachStudent<T>(fn: (s: Student, summary: any) => Promise<T>): Promise<{ student: Student; summary: any; result?: T; error?: unknown }[]> {
    const roster = await this.getRoster();
    const out: { student: Student; summary: any; result?: T; error?: unknown }[] = [];
    for (const s of roster) {
      let summary: any = null;
      try {
        summary = await this.selectStudent(s);
        const result = await fn(s, summary);
        out.push({ student: s, summary, result });
      } catch (e: any) {
        if (e?.cause === "credential_rejected" || e?.cause === "login_backoff" || e?.cause === "credential_missing" || e?.cause === "rate_limited") throw e;
        out.push({ student: s, summary, error: e });
      }
    }
    return out;
  }
}
