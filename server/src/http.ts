/**
 * Minimal HTTP session for the Ascender Parent Portal: cookie jar, manual redirect handling,
 * request spacing, timeouts, and persisted cookies.
 */
import { NetworkError, RateLimitedError, TimeoutError } from "./errors.js";

export interface StoredCookie {
  name: string;
  value: string;
  path: string;
}

export interface HttpResult {
  status: number;
  headers: Headers;
  body: string;
  url: string;
  location: string | null;
}

export const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export class HttpSession {
  private cookies = new Map<string, StoredCookie>();
  private lastRequest = 0;
  requests = 0;

  constructor(
    public readonly baseUrl: string,
    private readonly opts: { timeoutMs: number; minDelayMs: number; fetchImpl?: typeof fetch } = { timeoutMs: 30000, minDelayMs: 350 },
  ) {}

  exportCookies(): StoredCookie[] {
    return [...this.cookies.values()];
  }
  importCookies(list: StoredCookie[] | undefined) {
    this.cookies.clear();
    for (const c of list || []) if (c && c.name) this.cookies.set(c.name, { name: c.name, value: c.value, path: c.path || "/" });
  }
  clearCookies() {
    this.cookies.clear();
  }
  hasSessionCookie(): boolean {
    return this.cookies.has("JSESSIONID");
  }

  private cookieHeader(url: URL): string {
    return [...this.cookies.values()]
      .filter((c) => url.pathname.startsWith(c.path))
      .map((c) => c.name + "=" + c.value)
      .join("; ");
  }

  private storeCookies(headers: Headers) {
    const list: string[] = typeof (headers as any).getSetCookie === "function" ? (headers as any).getSetCookie() : [];
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let path = "/";
      let expired = false;
      for (const a of attrs) {
        const [k, v] = a.split("=").map((x) => x.trim());
        if (k.toLowerCase() === "path" && v) path = v;
        if (k.toLowerCase() === "max-age" && Number(v) <= 0) expired = true;
      }
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, { name, value, path });
    }
  }

  private async pace() {
    const wait = this.lastRequest + this.opts.minDelayMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastRequest = Date.now();
  }

  /** One request, redirects NOT followed. */
  async request(method: "GET" | "POST", pathOrUrl: string, opts: { form?: Record<string, string>; xhr?: boolean; referer?: string } = {}): Promise<HttpResult> {
    await this.pace();
    const url = new URL(pathOrUrl, this.baseUrl);
    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT,
      Accept: opts.xhr ? "application/json, text/javascript, */*; q=0.01" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    };
    const cookie = this.cookieHeader(url);
    if (cookie) headers.Cookie = cookie;
    if (opts.xhr) headers["X-Requested-With"] = "XMLHttpRequest";
    if (opts.referer) headers.Referer = new URL(opts.referer, this.baseUrl).toString();
    let body: string | undefined;
    if (opts.form) {
      body = new URLSearchParams(opts.form).toString();
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      headers.Origin = url.origin;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs);
    let resp: Response;
    try {
      this.requests++;
      resp = await (this.opts.fetchImpl || fetch)(url, { method, headers, body, redirect: "manual", signal: ctrl.signal });
    } catch (e: any) {
      if (e?.name === "AbortError") throw new TimeoutError("Timed out waiting for " + url.pathname);
      throw new NetworkError("Network error requesting " + url.pathname + ": " + (e?.cause?.code || e?.message || "unknown"));
    } finally {
      clearTimeout(timer);
    }
    this.storeCookies(resp.headers);
    if (resp.status === 429) {
      const ra = Number(resp.headers.get("retry-after"));
      throw new RateLimitedError("HTTP 429 from " + url.pathname, Number.isFinite(ra) && ra > 0 ? ra * 1000 : null);
    }
    const text = await resp.text();
    return { status: resp.status, headers: resp.headers, body: text, url: url.toString(), location: resp.headers.get("location") };
  }

  /** GET following redirects (same host only), up to maxHops. */
  async getFollow(pathOrUrl: string, opts: { xhr?: boolean; maxHops?: number } = {}): Promise<HttpResult & { redirectedToLogin: boolean }> {
    let current = pathOrUrl;
    let res = await this.request("GET", current, { xhr: opts.xhr });
    let hops = 0;
    let redirectedToLogin = false;
    while (res.status >= 300 && res.status < 400 && res.location && hops < (opts.maxHops ?? 6)) {
      const next = new URL(res.location, res.url);
      if (next.origin !== new URL(this.baseUrl).origin) break;
      if (/\/ParentPortal\/login\b/i.test(next.pathname)) redirectedToLogin = true;
      res = await this.request("GET", next.toString(), { xhr: opts.xhr });
      hops++;
    }
    if (/\/ParentPortal\/login\b/i.test(new URL(res.url).pathname)) redirectedToLogin = true;
    return { ...res, redirectedToLogin };
  }
}
