/**
 * District and portal host resolution.
 *
 * Ascender serves districts from numbered hosts (https://portals01.ascendertx.com ... portals20...).
 * A district's public login page, GET /ParentPortal/login?distid=<id>, shows the district name on the
 * host that serves it. On any other host the same page shows the placeholder "Texas ISD" and an
 * "invalid district" message (data-localize="login.invalidDistid"). That marker identifies the host
 * without logging in.
 *
 * Parents can give the whole portal login link (ASCENDER_PORTAL_URL); the host and district id are read
 * from it. With only ASCENDER_DISTRICT_ID, the right host is found by probing the numbered hosts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_BASE_URL = "https://portals10.ascendertx.com";

/** Numbered portals hosts probed when only a district id is known: portals10, then portals20, then the rest of 01..20. */
export const PROBE_HOSTS: string[] = [DEFAULT_BASE_URL, "https://portals20.ascendertx.com", ...Array.from({ length: 20 }, (_, i) => "https://portals" + String(i + 1).padStart(2, "0") + ".ascendertx.com")].filter(
  (h, i, a) => a.indexOf(h) === i,
);

export interface PortalUrlParts {
  baseUrl: string;
  districtId?: string;
  /** Set when the link used a loginNN host, which was mapped to portalsNN. */
  mappedFrom?: string;
}

/** Reads the host and district id from a portal login link. Throws Error with a user-facing message. */
export function parsePortalUrl(raw: string): PortalUrlParts {
  let s = raw.trim().replace(/^["'<]+|[>"']+$/g, "");
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error("ASCENDER_PORTAL_URL is not a valid URL.");
  }
  let host = u.hostname.toLowerCase();
  let mappedFrom: string | undefined;
  const login = host.match(/^login(\d+)\.(ascendertx\.com)$/);
  if (login) {
    mappedFrom = host;
    host = "portals" + login[1] + "." + login[2];
  }
  let districtId: string | undefined;
  for (const [k, v] of u.searchParams) {
    if (/^(distid|district|districtid|countydistrict)$/i.test(k) && v.trim()) {
      districtId = v.trim();
      break;
    }
  }
  if (!districtId) {
    const m = u.hash.match(/distid=([^&]+)/i);
    if (m) districtId = decodeURIComponent(m[1]).trim();
  }
  return { baseUrl: u.protocol + "//" + host + (u.port ? ":" + u.port : ""), districtId, mappedFrom };
}

/** True when a login page response shows that this host serves the requested district. */
export function servesDistrict(status: number, body: string): boolean {
  if (status !== 200) return false;
  if (/login\.invalidDistid/.test(body)) return false;
  return /name="_csrf"/.test(body);
}

/** True when a login page response is the portal's "invalid district" page (wrong host or wrong id). */
export function invalidDistrictPage(status: number, body: string): boolean {
  return status === 200 && /login\.invalidDistid/.test(body);
}

export function defaultHostCacheFile(): string {
  return join(homedir(), ".cache", "ascender-mcp", "hosts.json");
}

type HostMap = Record<string, { baseUrl: string; savedAt: string }>;

export function readHostCache(file: string, districtId: string): string | undefined {
  try {
    if (!existsSync(file)) return undefined;
    const m = JSON.parse(readFileSync(file, "utf8")) as HostMap;
    const v = m[districtId]?.baseUrl;
    return typeof v === "string" && /^https?:\/\//.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function writeHostCache(file: string, districtId: string, baseUrl: string | null) {
  try {
    let m: HostMap = {};
    if (existsSync(file)) {
      try {
        m = JSON.parse(readFileSync(file, "utf8")) as HostMap;
      } catch {
        m = {};
      }
    }
    if (baseUrl) m[districtId] = { baseUrl, savedAt: new Date().toISOString() };
    else delete m[districtId];
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(m), { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch {
    /* best-effort */
  }
}
