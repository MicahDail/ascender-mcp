/** Offline tests for URL-only district configuration: ASCENDER_PORTAL_URL is the only host/district setting. */
import { describe, it, expect, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { fakePortal } from "./helpers.js";
import { createServer } from "../src/index.js";
import { AscenderClient, configFromEnv } from "../src/client.js";
import { parsePortalUrl } from "../src/district.js";

let mcp: Client;
async function call(c: AscenderClient) {
  const server = createServer(c);
  const [a, b] = InMemoryTransport.createLinkedPair();
  mcp = new Client({ name: "d", version: "0" });
  await Promise.all([server.connect(a), mcp.connect(b)]);
  const r: any = await mcp.callTool({ name: "ascender_healthcheck", arguments: {} });
  await mcp.close();
  return { ...JSON.parse(r.content[0].text), isError: !!r.isError };
}
afterEach(async () => {
  try {
    await mcp?.close();
  } catch {
    /* ignore */
  }
});

const LINK = "https://portals10.ascendertx.com/ParentPortal/login?distid=XXXXXX";

describe("portal URL parsing", () => {
  it("reads host and distid from portals links", () => {
    expect(parsePortalUrl("https://portals20.ascendertx.com/ParentPortal/login?distid=123456")).toEqual({ baseUrl: "https://portals20.ascendertx.com", districtId: "123456" });
    expect(parsePortalUrl("portals05.ascendertx.com/ParentPortal/login.html?distid=000123")).toEqual({ baseUrl: "https://portals05.ascendertx.com", districtId: "000123" });
    expect(parsePortalUrl("<https://portals05.ascendertx.com/ParentPortal/login?lang=en&distid=42>")).toEqual({ baseUrl: "https://portals05.ascendertx.com", districtId: "42" });
    expect(parsePortalUrl("http://PORTALS10.ascendertx.com/ParentPortal/login?distid=7")).toEqual({ baseUrl: "https://portals10.ascendertx.com", districtId: "7" });
  });

  it("maps login hosts to the portals host with the same number", () => {
    expect(parsePortalUrl("https://login20.ascendertx.com/ParentPortal/login.html?distid=123456")).toEqual({ baseUrl: "https://portals20.ascendertx.com", districtId: "123456" });
  });

  it("rejects invalid links with a message that says what to paste", () => {
    expect(() => parsePortalUrl("https://[bad")).toThrow(/not a valid URL.*Parent Portal login link/);
    expect(() => parsePortalUrl("https://example.com/ParentPortal/login?distid=123456")).toThrow(/not an Ascender Parent Portal host/);
    expect(() => parsePortalUrl("https://portals.ascendertx.com/ParentPortal/login?distid=123456")).toThrow(/not an Ascender Parent Portal host/);
    expect(() => parsePortalUrl("https://portals20.ascendertx.com.evil.test/ParentPortal/login?distid=1")).toThrow(/not an Ascender Parent Portal host/);
    expect(() => parsePortalUrl("https://portals20.ascendertx.com/ParentPortal/login")).toThrow(/no distid value/);
    expect(() => parsePortalUrl("https://portals20.ascendertx.com/ParentPortal/login?distid=")).toThrow(/no distid value/);
    expect(() => parsePortalUrl("https://portals20.ascendertx.com/ParentPortal/login?distid=abc")).toThrow(/invalid distid/);
  });
});

describe("configuration from env", () => {
  const creds = { ASCENDER_USERNAME: "user", ASCENDER_PASSWORD: "pw" };

  it("ASCENDER_PORTAL_URL sets host and district", () => {
    const c = configFromEnv({ ...creds, ASCENDER_PORTAL_URL: "https://login20.ascendertx.com/ParentPortal/login.html?distid=123456" });
    expect(c).toMatchObject({ username: "user", password: "pw", baseUrl: "https://portals20.ascendertx.com", districtId: "123456" });
    expect(c.configError).toBeUndefined();
  });

  it("missing ASCENDER_PORTAL_URL is a config error, even when the old variables are set", () => {
    expect(configFromEnv(creds).configError).toMatch(/ASCENDER_PORTAL_URL is not set/);
    const old = configFromEnv({ ...creds, ASCENDER_DISTRICT_ID: "123456", ASCENDER_BASE_URL: "https://portals10.ascendertx.com" });
    expect(old.configError).toMatch(/ASCENDER_PORTAL_URL is not set/);
    expect(old.configError).toMatch(/no longer used/);
    expect(old.districtId).toBeUndefined();
    expect(old.baseUrl).toBe("");
  });

  it("invalid ASCENDER_PORTAL_URL is a config error", () => {
    expect(configFromEnv({ ...creds, ASCENDER_PORTAL_URL: "https://example.com/?distid=1" }).configError).toMatch(/not an Ascender Parent Portal host/);
    expect(configFromEnv({ ...creds, ASCENDER_PORTAL_URL: "https://portals20.ascendertx.com/ParentPortal/login" }).configError).toMatch(/no distid/);
  });
});

describe("tool calls with URL-only configuration", () => {
  it("logs in and reports the host from the portal link", async () => {
    const fp = fakePortal();
    const env = configFromEnv({ ASCENDER_USERNAME: "user", ASCENDER_PASSWORD: "pw", ASCENDER_PORTAL_URL: "https://portals10.ascendertx.com/ParentPortal/login?distid=000000" });
    const r = await call(new AscenderClient({ ...env, baseUrl: "https://portal.example.test", minDelayMs: 0, fetchImpl: fp.impl }));
    expect(r.ok).toBe(true);
    expect(r.baseUrl).toBe("https://portal.example.test");
    expect(r.hostSource).toBeUndefined();
    expect(r.hostProbes).toBeUndefined();
    expect(fp.calls.some((c) => c.path.includes("distid=000000"))).toBe(true);
  });

  it("missing portal URL fails fast with config_missing and no request", async () => {
    const fp = fakePortal();
    const env = configFromEnv({ ASCENDER_USERNAME: "user", ASCENDER_PASSWORD: "pw", ASCENDER_DISTRICT_ID: "000000", ASCENDER_BASE_URL: "https://portals10.ascendertx.com" });
    const r = await call(new AscenderClient({ ...env, minDelayMs: 0, fetchImpl: fp.impl }));
    expect(r.isError).toBe(true);
    expect(r.cause).toBe("config_missing");
    expect(r.message).toMatch(/ASCENDER_PORTAL_URL is not set/);
    expect(r.fix).toContain("Parent Portal login link");
    expect(fp.calls).toHaveLength(0);
  });

  it("invalid portal URL fails fast with config_missing and no request", async () => {
    const fp = fakePortal();
    const env = configFromEnv({ ASCENDER_USERNAME: "user", ASCENDER_PASSWORD: "pw", ASCENDER_PORTAL_URL: "https://portals10.ascendertx.com/ParentPortal/login" });
    const r = await call(new AscenderClient({ ...env, minDelayMs: 0, fetchImpl: fp.impl }));
    expect(r.cause).toBe("config_missing");
    expect(r.message).toMatch(/no distid/);
    expect(fp.calls).toHaveLength(0);
    expect(LINK).toContain("distid");
  });

  it("reports config_missing when the portal says the host does not serve the district", async () => {
    const fp = fakePortal();
    const impl = (async (input: any, init: any = {}) => {
      const url = new URL(input instanceof URL ? input.href : typeof input === "string" ? input : input.url);
      if (url.pathname === "/ParentPortal/login") return new Response('<html><meta name="_csrf" content="x"><span data-localize="login.invalidDistid"></span></html>', { status: 200 });
      return (fp.impl as any)(input, init);
    }) as typeof fetch;
    const r = await call(new AscenderClient({ username: "user", password: "pw", districtId: "000000", baseUrl: "https://portal.example.test", minDelayMs: 0, fetchImpl: impl }));
    expect(r.cause).toBe("config_missing");
    expect(r.message).toMatch(/does not serve district id 000000/);
    expect(fp.calls.some((c) => c.path.startsWith("/ParentPortal/loginPP"))).toBe(false);
  });
});
