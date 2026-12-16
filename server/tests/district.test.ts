/** Offline tests for district/host configuration: ASCENDER_PORTAL_URL, automatic host discovery and the host cache. */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { fakePortal, fx, BASE } from "./helpers.js";
import { createServer } from "../src/index.js";
import { AscenderClient, configFromEnv } from "../src/client.js";
import { parsePortalUrl, servesDistrict, invalidDistrictPage, defaultHostCacheFile, readHostCache, writeHostCache, PROBE_HOSTS } from "../src/district.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asc-district-"));
const H = (n: string) => "https://portals" + n + ".example.test";
const invalidPage = '<html><meta name="_csrf" content="x"><span data-localize="login.invalidDistid"></span></html>';
const goodPage = fx("login.html");

/** Fake portal where only `serving` hosts show the district on the login page. */
function districtPortal(serving: string[], opts: { down?: string[]; status?: Record<string, number> } = {}) {
  const fp = fakePortal();
  const hosts: string[] = [];
  const impl = (async (input: any, init: any = {}) => {
    const url = new URL(input instanceof URL ? input.href : typeof input === "string" ? input : input.url);
    hosts.push(url.host + url.pathname);
    if (url.pathname === "/ParentPortal/login" && (init.method || "GET") === "GET") {
      if (opts.down?.includes(url.origin)) throw new TypeError("fetch failed");
      if (opts.status?.[url.origin]) return new Response("busy", { status: opts.status[url.origin] });
      if (!serving.includes(url.origin)) return new Response(invalidPage, { status: 200, headers: { "content-type": "text/html" } });
      return new Response(goodPage, { status: 200, headers: { "content-type": "text/html" } });
    }
    return (fp.impl as any)(input, init);
  }) as typeof fetch;
  return { impl, hosts, fp };
}

let mcp: Client;
async function call(c: AscenderClient, name = "ascender_healthcheck") {
  const server = createServer(c);
  const [a, b] = InMemoryTransport.createLinkedPair();
  mcp = new Client({ name: "d", version: "0" });
  await Promise.all([server.connect(a), mcp.connect(b)]);
  const r: any = await mcp.callTool({ name, arguments: {} });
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

describe("portal URL parsing", () => {
  it("reads host and distid from portals and login links", () => {
    expect(parsePortalUrl("https://portals20.ascendertx.com/ParentPortal/login?distid=123456")).toEqual({ baseUrl: "https://portals20.ascendertx.com", districtId: "123456", mappedFrom: undefined });
    expect(parsePortalUrl("https://login20.ascendertx.com/ParentPortal/login.html?distid=123456")).toEqual({ baseUrl: "https://portals20.ascendertx.com", districtId: "123456", mappedFrom: "login20.ascendertx.com" });
    expect(parsePortalUrl("portals05.ascendertx.com/ParentPortal/login.html?DISTID=000123")).toMatchObject({ baseUrl: "https://portals05.ascendertx.com", districtId: "000123" });
    expect(parsePortalUrl("<https://portals05.ascendertx.com/ParentPortal/login?lang=en&distid=42>")).toMatchObject({ districtId: "42" });
    expect(parsePortalUrl("https://portals05.ascendertx.com/ParentPortal/").districtId).toBeUndefined();
    expect(() => parsePortalUrl("https://[bad")).toThrow(/not a valid URL/);
  });

  it("recognises the invalid-district marker", () => {
    expect(servesDistrict(200, goodPage)).toBe(true);
    expect(servesDistrict(200, invalidPage)).toBe(false);
    expect(servesDistrict(503, goodPage)).toBe(false);
    expect(servesDistrict(200, "<html>no token</html>")).toBe(false);
    expect(invalidDistrictPage(200, invalidPage)).toBe(true);
    expect(invalidDistrictPage(503, invalidPage)).toBe(false);
    expect(PROBE_HOSTS[0]).toBe("https://portals10.ascendertx.com");
    expect(PROBE_HOSTS).toHaveLength(20);
    expect(PROBE_HOSTS[1]).toBe("https://portals20.ascendertx.com");
  });

  it("host cache reads, writes, forgets and survives bad files", () => {
    const dir = tmp();
    const f = path.join(dir, "sub", "hosts.json");
    expect(readHostCache(f, "1")).toBeUndefined();
    writeHostCache(f, "1", BASE);
    writeHostCache(f, "2", H("03"));
    expect(readHostCache(f, "1")).toBe(BASE);
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    writeHostCache(f, "1", null);
    expect(readHostCache(f, "1")).toBeUndefined();
    expect(readHostCache(f, "2")).toBe(H("03"));
    fs.writeFileSync(f, "{bad");
    expect(readHostCache(f, "2")).toBeUndefined();
    writeHostCache(f, "3", H("04"));
    expect(readHostCache(f, "3")).toBe(H("04"));
    fs.writeFileSync(f, JSON.stringify({ 5: { baseUrl: "ftp://x" } }));
    expect(readHostCache(f, "5")).toBeUndefined();
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "x");
    writeHostCache(path.join(blocker, "hosts.json"), "1", H("01"));
    expect(defaultHostCacheFile()).toMatch(/\/\.cache\/ascender-mcp\/hosts\.json$/);
  });
});

describe("configuration from env", () => {
  it("ASCENDER_PORTAL_URL sets host and district", () => {
    const c = configFromEnv({ ASCENDER_PORTAL_URL: "https://login20.ascendertx.com/ParentPortal/login.html?distid=123456" });
    expect(c).toMatchObject({ baseUrl: "https://portals20.ascendertx.com", districtId: "123456", hostFromPortalUrl: true });
    expect(c.autoDiscoverHost).toBeUndefined();
    expect(c.configError).toBeUndefined();
  });

  it("only ASCENDER_DISTRICT_ID enables discovery; ASCENDER_BASE_URL pins the host", () => {
    expect(configFromEnv({ ASCENDER_DISTRICT_ID: "123456" }).autoDiscoverHost).toBe(true);
    const pinned = configFromEnv({ ASCENDER_DISTRICT_ID: "123456", ASCENDER_BASE_URL: "https://portals10.ascendertx.com/" });
    expect(pinned.autoDiscoverHost).toBeUndefined();
    expect(pinned.baseUrl).toBe("https://portals10.ascendertx.com");
  });

  it("reports conflicts and bad URLs", () => {
    expect(configFromEnv({ ASCENDER_PORTAL_URL: "https://portals20.ascendertx.com/ParentPortal/login?distid=1", ASCENDER_DISTRICT_ID: "2" }).configError).toMatch(/distid=1 but ASCENDER_DISTRICT_ID is 2/);
    expect(configFromEnv({ ASCENDER_PORTAL_URL: "https://portals20.ascendertx.com/ParentPortal/login?distid=1", ASCENDER_BASE_URL: "https://portals10.ascendertx.com" }).configError).toMatch(/ASCENDER_BASE_URL/);
    expect(configFromEnv({ ASCENDER_PORTAL_URL: "https://portals20.ascendertx.com/ParentPortal/login?distid=1", ASCENDER_DISTRICT_ID: "1", ASCENDER_BASE_URL: "https://portals20.ascendertx.com" }).configError).toBeUndefined();
    expect(configFromEnv({ ASCENDER_PORTAL_URL: "https://[bad" }).configError).toMatch(/not a valid URL/);
    const noDist = configFromEnv({ ASCENDER_PORTAL_URL: "https://portals20.ascendertx.com/ParentPortal/login", ASCENDER_DISTRICT_ID: "7" });
    expect(noDist).toMatchObject({ districtId: "7", baseUrl: "https://portals20.ascendertx.com" });
  });
});

describe("host resolution at login", () => {
  const base = (impl: typeof fetch, extra: any = {}) => ({ username: "user", password: "pw", districtId: "000000", minDelayMs: 0, fetchImpl: impl, hostCacheFile: path.join(tmp(), "hosts.json"), probeHosts: [H("10"), H("01"), BASE], ...extra });

  it("discovers the host when only the district id is set, then remembers it", async () => {
    const p = districtPortal([BASE]);
    const cfg = base(p.impl, { baseUrl: H("10"), autoDiscoverHost: true });
    const r = await call(new AscenderClient(cfg));
    expect(r.ok).toBe(true);
    expect(r.baseUrl).toBe(BASE);
    expect(r.hostSource).toBe("discovered");
    expect(r.hostProbes).toBe(3);
    expect(readHostCache(cfg.hostCacheFile, "000000")).toBe(BASE);

    const p2 = districtPortal([BASE]);
    const r2 = await call(new AscenderClient({ ...cfg, fetchImpl: p2.impl }));
    expect(r2.ok).toBe(true);
    expect(r2.hostSource).toBe("cache");
    expect(r2.hostProbes).toBe(0);
    expect(r2.baseUrl).toBe(BASE);
  });

  it("uses the host from ASCENDER_PORTAL_URL without probing", async () => {
    const p = districtPortal([BASE]);
    const env = configFromEnv({ ASCENDER_PORTAL_URL: BASE + "/ParentPortal/login?distid=000000" });
    const r = await call(new AscenderClient({ ...env, ...base(p.impl), hostCacheFile: path.join(tmp(), "h.json") }));
    expect(r.ok).toBe(true);
    expect(r.hostSource).toBe("portal_url");
    expect(r.hostProbes).toBe(0);
  });

  it("moves to the serving host when the configured host shows the invalid-district page", async () => {
    const p = districtPortal([BASE]);
    const r = await call(new AscenderClient(base(p.impl, { baseUrl: H("10") })));
    expect(r.ok).toBe(true);
    expect(r.baseUrl).toBe(BASE);
    expect(r.hostSource).toBe("discovered");
  });

  it("rediscovers when the remembered host no longer serves the district", async () => {
    const file = path.join(tmp(), "hosts.json");
    writeHostCache(file, "000000", H("01"));
    const p = districtPortal([BASE]);
    const r = await call(new AscenderClient(base(p.impl, { baseUrl: H("10"), autoDiscoverHost: true, hostCacheFile: file })));
    expect(r.ok).toBe(true);
    expect(r.baseUrl).toBe(BASE);
    expect(readHostCache(file, "000000")).toBe(BASE);
  });

  it("fails with config_missing when no host serves the district, skipping unreachable hosts", async () => {
    const p = districtPortal([], { down: [H("01")], status: { [BASE]: 503 } });
    const r = await call(new AscenderClient(base(p.impl, { baseUrl: H("10"), autoDiscoverHost: true })));
    expect(r.isError).toBe(true);
    expect(r.cause).toBe("config_missing");
    expect(r.fix).toMatch(/ASCENDER_PORTAL_URL/);
  });

  it("fails with config_missing when a pinned host and every other host reject the district", async () => {
    const p = districtPortal([]);
    const r = await call(new AscenderClient(base(p.impl, { baseUrl: H("10") })));
    expect(r.cause).toBe("config_missing");
  });

  it("reports network_error when no host can be reached", async () => {
    const p = districtPortal([], { down: [H("10"), H("01"), BASE] });
    const r = await call(new AscenderClient(base(p.impl, { baseUrl: H("10"), autoDiscoverHost: true })));
    expect(r.cause).toBe("network_error");
  });

  it("reports configuration conflicts and a missing district with a helpful fix", async () => {
    const p = districtPortal([H("10")]);
    const c = await call(new AscenderClient(base(p.impl, { baseUrl: H("10"), configError: "conflict" })));
    expect(c.cause).toBe("config_missing");
    expect(p.hosts).toHaveLength(0);
    const m = await call(new AscenderClient(base(p.impl, { baseUrl: H("10"), districtId: undefined })));
    expect(m.cause).toBe("config_missing");
    expect(m.fix).toMatch(/ASCENDER_PORTAL_URL/);
    expect(p.hosts).toHaveLength(0);
  });

  it("keeps working with a session cache file after switching hosts", async () => {
    const dir = tmp();
    const p = districtPortal([BASE]);
    const r = await call(new AscenderClient(base(p.impl, { baseUrl: H("10"), autoDiscoverHost: true, cacheFile: path.join(dir, "cache.json") })));
    expect(r.ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "cache.json"), "utf8")).baseUrl).toBe(BASE);
  });
});
