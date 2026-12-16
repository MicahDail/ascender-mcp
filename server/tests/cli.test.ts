import { describe, it, expect } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadDotEnv } from "../src/index.js";
import { VERSION } from "../src/version.js";
import { redact, registerSecret, describeError, NetworkError, TimeoutError } from "../src/errors.js";
import { HttpSession } from "../src/http.js";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, "..", "dist", "index.js");

describe("CLI", () => {
  it("--version and --help", async () => {
    expect((await run(process.execPath, [entry, "--version"])).stdout.trim()).toBe(VERSION);
    const h = await run(process.execPath, [entry, "--help"]);
    expect(h.stderr).toContain("ascender-mcp");
  });

  it("serves tools over Streamable HTTP", async () => {
    const port = 34000 + Math.floor(Math.random() * 1000);
    const { spawn } = await import("node:child_process");
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "asc-http-"));
    const proc = spawn(process.execPath, [entry, "--http", "--port", String(port)], { cwd: home, env: { PATH: process.env.PATH || "", HOME: home, ASCENDER_ENV_FILE: path.join(home, "none.env") }, stdio: "ignore" });
    try {
      let client: Client | null = null;
      for (let i = 0; i < 40 && !client; i++) {
        try {
          const c = new Client({ name: "http-test", version: "0" });
          await c.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:" + port + "/mcp")));
          client = c;
        } catch {
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      expect(client).toBeTruthy();
      const { tools } = await client!.listTools();
      expect(tools).toHaveLength(16);
      await client!.close();
      expect((await fetch("http://127.0.0.1:" + port + "/other")).status).toBe(404);
      expect((await fetch("http://127.0.0.1:" + port + "/mcp")).status).toBe(405);
      expect((await fetch("http://127.0.0.1:" + port + "/mcp", { method: "POST", body: "{bad", headers: { "content-type": "application/json" } })).status).toBe(400);
    } finally {
      proc.kill();
    }
  });

  it("loads .env without overriding existing variables", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asc-env-"));
    const file = path.join(dir, "x.env");
    fs.writeFileSync(file, "# comment\nASCENDER_TEST_A=\"one\"\nexport ASCENDER_TEST_B='two'\nASCENDER_TEST_C=three\nnot a pair\n");
    const prev = process.env.ASCENDER_ENV_FILE;
    process.env.ASCENDER_ENV_FILE = file;
    process.env.ASCENDER_TEST_C = "keep";
    try {
      loadDotEnv();
      expect(process.env.ASCENDER_TEST_A).toBe("one");
      expect(process.env.ASCENDER_TEST_B).toBe("two");
      expect(process.env.ASCENDER_TEST_C).toBe("keep");
    } finally {
      if (prev === undefined) delete process.env.ASCENDER_ENV_FILE;
      else process.env.ASCENDER_ENV_FILE = prev;
      for (const k of ["ASCENDER_TEST_A", "ASCENDER_TEST_B", "ASCENDER_TEST_C"]) delete process.env[k];
    }
    process.env.ASCENDER_ENV_FILE = path.join(dir, "missing.env");
    loadDotEnv();
    if (prev === undefined) delete process.env.ASCENDER_ENV_FILE;
    else process.env.ASCENDER_ENV_FILE = prev;
  });
});

describe("errors and http", () => {
  it("redacts registered secrets and session values", () => {
    registerSecret("s3cr3tvalue");
    expect(redact("x s3cr3tvalue y")).toBe("x [redacted] y");
    expect(redact("a jsessionid=XYZ&b=1")).not.toContain("XYZ");
    expect(redact("_csrf=abc")).not.toContain("abc");
    expect(describeError(new Error("boom")).cause).toBe("unknown");
    expect(describeError(new NetworkError("n")).fix).toBeTruthy();
    expect(describeError(new TimeoutError("t")).cause).toBe("timeout");
    expect(describeError("str").message).toBe("str");
  });

  it("maps network failures and timeouts", async () => {
    const failing = (async () => {
      throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    }) as unknown as typeof fetch;
    const s = new HttpSession("https://portal.example.test", { timeoutMs: 1000, minDelayMs: 0, fetchImpl: failing });
    await expect(s.request("GET", "/x")).rejects.toMatchObject({ cause: "network_error" });
    const slow = ((_u: any, init: any) =>
      new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
    const s2 = new HttpSession("https://portal.example.test", { timeoutMs: 20, minDelayMs: 5, fetchImpl: slow });
    await expect(s2.request("GET", "/x")).rejects.toMatchObject({ cause: "timeout" });
    await expect(s2.request("GET", "/y")).rejects.toMatchObject({ cause: "timeout" });
  });

  it("stores, expires and exports cookies", async () => {
    let n = 0;
    const impl = (async () => {
      n++;
      const h = new Headers();
      if (n === 1) {
        h.append("set-cookie", "JSESSIONID=a; Path=/ParentPortal");
        h.append("set-cookie", "OTHER=b; Path=/");
      } else h.append("set-cookie", "OTHER=; Path=/; Max-Age=0");
      return new Response("ok", { status: 200, headers: h });
    }) as unknown as typeof fetch;
    const s = new HttpSession("https://portal.example.test", { timeoutMs: 1000, minDelayMs: 0, fetchImpl: impl });
    await s.request("GET", "/ParentPortal/home");
    expect(s.hasSessionCookie()).toBe(true);
    expect(s.exportCookies()).toHaveLength(2);
    await s.request("GET", "/ParentPortal/home");
    expect(s.exportCookies().map((c) => c.name)).toEqual(["JSESSIONID"]);
    const copy = s.exportCookies();
    s.clearCookies();
    expect(s.hasSessionCookie()).toBe(false);
    s.importCookies(copy);
    expect(s.hasSessionCookie()).toBe(true);
    s.importCookies(undefined);
    expect(s.exportCookies()).toHaveLength(0);
  });
});
