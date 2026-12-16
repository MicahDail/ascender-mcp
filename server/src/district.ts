/**
 * Portal link parsing.
 *
 * Ascender serves districts from numbered hosts (https://portals10.ascendertx.com, portals20, ...).
 * A district's Parent Portal login link carries both the host and the district id (?distid=...).
 * ASCENDER_PORTAL_URL is that link; the server reads the host and district id from it.
 * Some districts link to login10.ascendertx.com, login20.ascendertx.com, and so on, which are mapped to the portals host with the same number.
 */

export interface PortalUrlParts {
  baseUrl: string;
  districtId: string;
}

const LINK_HINT = "Copy your district's Parent Portal login link from the district website (for example https://portals10.ascendertx.com/ParentPortal/login?distid=XXXXXX) and set ASCENDER_PORTAL_URL to it.";

/** Reads the host and district id from a portal login link. Throws Error with a user-facing message. */
export function parsePortalUrl(raw: string): PortalUrlParts {
  let s = raw.trim().replace(/^["'<]+|[>"']+$/g, "");
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error("ASCENDER_PORTAL_URL is not a valid URL. " + LINK_HINT);
  }
  let host = u.hostname.toLowerCase();
  const login = host.match(/^login(\d+)\.ascendertx\.com$/);
  if (login) host = "portals" + login[1] + ".ascendertx.com";
  if (!/^portals\d+\.ascendertx\.com$/.test(host)) {
    throw new Error("ASCENDER_PORTAL_URL host " + u.hostname + " is not an Ascender Parent Portal host (expected a host such as portals10.ascendertx.com or portals20.ascendertx.com, or login10.ascendertx.com, login20.ascendertx.com, and so on). " + LINK_HINT);
  }
  const districtId = (u.searchParams.get("distid") || "").trim();
  if (!districtId) {
    throw new Error("ASCENDER_PORTAL_URL has no distid value. The portal link must include the district, for example ?distid=XXXXXX. " + LINK_HINT);
  }
  if (!/^\d+$/.test(districtId)) {
    throw new Error("ASCENDER_PORTAL_URL has an invalid distid value (expected digits). " + LINK_HINT);
  }
  return { baseUrl: "https://" + host, districtId };
}

export const PORTAL_URL_HINT = LINK_HINT;
