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
import { DEFAULT_BASE_URL, PROBE_HOSTS, defaultHostCacheFile, invalidDistrictPage, parsePortalUrl, readHostCache, servesDistrict, writeHostCache } from "./district.js";

export interface ClientConfig {
  username?: string;
  password?: string;
  districtId?: string;
  baseUrl: string;
  cacheFile?: string;
  /** Find the numbered portals host for the district automatically (only a district id was given). */
  autoDiscoverHost?: boolean;
  /** The host came from ASCENDER_PORTAL_URL. */
  hostFromPortalUrl?: boolean;
  /** File that remembers district id -> host. Defaults to ~/.cache/ascender-mcp/hosts.json. */
  hostCacheFile?: string;
  /** Hosts probed during discovery (tests override this). */
  probeHosts?: string[];
  /** Problem found while reading the configuration; reported on the first tool call. */
  configError?: string;
  timeoutMs?: number;
  minDelayMs?: number;
  fetchImpl?: typeof fetch;
}

const trim = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);
const normUrl = (v: string) => v.trim().replace(/\/+$/, "");

/**
 * Reads configuration from the environment.
 * - ASCENDER_PORTAL_URL: the full portal login link; host and district id are read from it.
 * - ASCENDER_DISTRICT_ID / ASCENDER_BASE_URL: still work as before.
 * - Only ASCENDER_DISTRICT_ID: the host is discovered automatically.
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ClientConfig {
  const cfg: ClientConfig = {
    username: trim(env.ASCENDER_USERNAME),
    password: env.ASCENDER_PASSWORD || undefined,
    districtId: trim(env.ASCENDER_DISTRICT_ID),
    baseUrl: normUrl(trim(env.ASCENDER_BASE_URL) || DEFAULT_BASE_URL),
    cacheFile: trim(env.ASCENDER_CACHE_FILE),
    timeoutMs: env.ASCENDER_TIMEOUT_MS ? Number(env.ASCENDER_TIMEOUT_MS) : undefined,
    minDelayMs: env.ASCENDER_MIN_DELAY_MS ? Number(env.ASCENDER_MIN_DELAY_MS) : undefined,
    hostCacheFile: trim(env.ASCENDER_HOST_CACHE_FILE),
  };
  const portalUrl = trim(env.ASCENDER_PORTAL_URL);
  const errors: string[] = [];
  if (portalUrl) {
    try {
      const p = parsePortalUrl(portalUrl);
      if (p.districtId) {
        if (cfg.districtId && cfg.districtId !== p.districtId) errors.push("ASCENDER_PORTAL_URL has distid=" + p.districtId + " but ASCENDER_DISTRICT_ID is " + cfg.districtId + ". Set only one, or make them match.");
        cfg.districtId = p.districtId;
      }
      if (trim(env.ASCENDER_BASE_URL) && normUrl(env.ASCENDER_BASE_URL!) !== p.baseUrl) {
        errors.push("ASCENDER_PORTAL_URL points to " + p.baseUrl + " but ASCENDER_BASE_URL is " + cfg.baseUrl + ". Set only one, or make them match.");
      }
      cfg.baseUrl = p.baseUrl;
      cfg.hostFromPortalUrl = true;
    } catch (e: any) {
      errors.push(e?.message || "ASCENDER_PORTAL_URL could not be read.");
    }
  } else if (!trim(env.ASCENDER_BASE_URL)) {
    cfg.autoDiscoverHost = true;
  }
  if (errors.length) cfg.configError = errors.join(" ");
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
  private hostResolved = false;
  private hostSource: "configured" | "portal_url" | "cache" | "discovered" | "default" = "configured";
  hostProbes = 0;

  constructor(readonly cfg: ClientConfig) {
    registerSecret(cfg.password);
    registerSecret(cfg.username);
    this.http = new HttpSession(cfg.baseUrl, { timeoutMs: cfg.timeoutMs ?? 30000, minDelayMs: cfg.minDelayMs ?? 350, fetchImpl: cfg.fetchImpl });
    if (cfg.autoDiscoverHost) this.hostSource = "default";
    else if (cfg.hostFromPortalUrl) this.hostSource = "portal_url";
    if (cfg.autoDiscoverHost && cfg.districtId && !cfg.configError) {
      const cached = readHostCache(this.hostCacheFile, cfg.districtId);
      if (cached) {
        this.setBaseUrl(cached);
        this.hostSource = "cache";
        this.hostResolved = true;
      }
    }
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

  private get hostCacheFile(): string {
    return this.cfg.hostCacheFile || defaultHostCacheFile();
  }

  private setBaseUrl(baseUrl: string) {
    const b = baseUrl.replace(/\/+$/, "");
    if (b === this.cfg.baseUrl) return;
    this.cfg.baseUrl = b;
    this.http.baseUrl = b;
    this.http.clearCookies();
    this.roster = null;
    this.loggedIn = false;
  }

  /** GET the public login page of a host for this district, without touching the session cookies. */
  private async probeHost(baseUrl: string): Promise<"serves" | "invalid" | "unknown"> {
    this.hostProbes++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs ?? 30000);
    try {
      const res = await (this.cfg.fetchImpl || fetch)(baseUrl + "/ParentPortal/login?distid=" + encodeURIComponent(this.cfg.districtId || ""), { redirect: "manual", signal: ctrl.signal });
      const body = await res.text();
      if (servesDistrict(res.status, body)) return "serves";
      if (invalidDistrictPage(res.status, body)) return "invalid";
      return "unknown";
    } catch {
      return "unknown";
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Finds the numbered portals host that serves the district by probing public login pages
   * (no login). Returns the host, or null when no host serves it.
   */
  private async discoverHost(skip?: string): Promise<string | null> {
    let unknown = 0;
    const hosts = (this.cfg.probeHosts || PROBE_HOSTS).filter((h) => h !== skip);
    for (const h of hosts) {
      const r = await this.probeHost(h);
      if (r === "serves") return h;
      if (r === "unknown") unknown++;
    }
    if (unknown === hosts.length && hosts.length) {
      throw new AscenderError("Could not reach any Ascender portal host to find the one for this district.", "network_error", "find district host", "Check the network connection, or set ASCENDER_PORTAL_URL to your district's portal login link.");
    }
    return null;
  }

  private districtNotFound(): AscenderError {
    return new AscenderError(
      "No Ascender portal host serves district id " + this.cfg.districtId + ".",
      "config_missing",
      "find district host",
      "Check the distid value in your district's Parent Portal login link. If your district's link uses a host that is not portalsNN.ascendertx.com, set ASCENDER_PORTAL_URL to that full link.",
    );
  }

  /** Resolves the portal host once per process when only a district id was configured. */
  private async ensureHost(): Promise<void> {
    if (this.hostResolved || !this.cfg.autoDiscoverHost || !this.cfg.districtId) return;
    const found = await this.discoverHost();
    if (!found) throw this.districtNotFound();
    this.setBaseUrl(found);
    this.hostSource = "discovered";
    this.hostResolved = true;
    writeHostCache(this.hostCacheFile, this.cfg.districtId, found);
    this.loadCache();
  }

  /** The configured host showed the "invalid district" page: look for the host that serves the district. */
  private async relocateHost(page: { status: number; body: string }): Promise<boolean> {
    if (!this.cfg.districtId || !invalidDistrictPage(page.status, page.body)) return false;
    const found = await this.discoverHost(this.cfg.baseUrl);
    if (!found) throw this.districtNotFound();
    this.setBaseUrl(found);
    this.hostSource = "discovered";
    this.hostResolved = true;
    writeHostCache(this.hostCacheFile, this.cfg.districtId, found);
    this.loadCache();
    return true;
  }

  hostInfo() {
    return { baseUrl: this.cfg.baseUrl, hostSource: this.hostSource, hostProbes: this.hostProbes };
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
      throw new AscenderError(this.cfg.configError, "config_missing", "configuration", "Fix the ASCENDER_* settings in the server environment.");
    }
    if (!this.cfg.username || !this.cfg.password) {
      throw new AscenderError("ASCENDER_USERNAME and ASCENDER_PASSWORD must be set.", "credential_missing", "login", "Set ASCENDER_USERNAME and ASCENDER_PASSWORD in the server environment.");
    }
    if (!this.cfg.districtId) {
      throw new AscenderError("No district is configured.", "config_missing", "login", "Set ASCENDER_PORTAL_URL to your district's Parent Portal login link (for example https://portalsNN.ascendertx.com/ParentPortal/login?distid=XXXXXX), or set ASCENDER_DISTRICT_ID to the distid value from that link. Without a district the portal rejects the login.");
    }
    if (this.lastLoginFailure && Date.now() - this.lastLoginFailure.at < LOGIN_BACKOFF_MS) {
      throw new AscenderError("Login failed recently (" + this.lastLoginFailure.error.message + "); not retrying for 5 minutes.", "login_backoff", "login", this.lastLoginFailure.error.fix);
    }
    await this.ensureHost();
    this.http.clearCookies();
    let page = await this.http.getFollow("/ParentPortal/login" + this.districtQuery);
    if (await this.relocateHost(page)) {
      this.http.clearCookies();
      page = await this.http.getFollow("/ParentPortal/login" + this.districtQuery);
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
      const err = new AscenderError("Login was not accepted (HTTP " + res.status + ").", "credential_rejected", "login", "Check ASCENDER_USERNAME, ASCENDER_PASSWORD and ASCENDER_DISTRICT_ID.");
      this.lastLoginFailure = { at: Date.now(), error: err };
      throw err;
    }
    let home;
    if (res.status >= 300 && res.status < 400 && loc) home = await this.http.getFollow(loc);
    else home = { ...res, redirectedToLogin: false };
    if (home.redirectedToLogin || isLoginPage(home.body) || !/\/ParentPortal\/home/.test(new URL(home.url).pathname)) {
      const err = new AscenderError("Login did not reach the home page (HTTP " + home.status + ").", "credential_rejected", "login", "Check ASCENDER_USERNAME, ASCENDER_PASSWORD and ASCENDER_DISTRICT_ID.");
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
