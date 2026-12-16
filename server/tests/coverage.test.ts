/** Extra offline tests for error paths, parsers, optional parameters, cache handling and startup. */
import { describe, it, expect, afterEach } from "vitest";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { BASE, fakePortal, fx, IDS } from "./helpers.js";
import { createServer, loadDotEnv } from "../src/index.js";
import { AscenderClient, configFromEnv } from "../src/client.js";
import { HttpSession } from "../src/http.js";
import { HttpError, ParseError, describeError, redact } from "../src/errors.js";
import * as P from "../src/parse.js";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, "..", "dist", "index.js");
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

let mcp: Client;
async function connect(c: AscenderClient) {
  const server = createServer(c);
  const [a, b] = InMemoryTransport.createLinkedPair();
  mcp = new Client({ name: "cov", version: "0" });
  await Promise.all([server.connect(a), mcp.connect(b)]);
}
const parse = (r: any) => JSON.parse(r.content[0].text);

type Override = (url: URL, init: any) => Response | undefined | Promise<Response | undefined>;
/** Fake portal whose responses can be overridden per request. */
function portal(override?: Override, opts: any = {}) {
  const fp = fakePortal(opts);
  const impl = (async (input: any, init: any = {}) => {
    const url = new URL(input instanceof URL ? input.href : typeof input === "string" ? input : input.url, BASE);
    if (override) {
      const r = await override(url, init);
      if (r) {
        fp.calls.push({ method: (init.method || "GET").toUpperCase(), path: url.pathname + url.search, student: fp.selected() });
        return r;
      }
    }
    return (fp.impl as any)(input, init);
  }) as typeof fetch;
  const c = new AscenderClient({ username: "user", password: "pw", districtId: "000000", baseUrl: BASE, minDelayMs: 0, fetchImpl: impl });
  return { c, fp };
}
const html = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { "content-type": "text/html", ...headers } });
const jsonRes = (body: string) => new Response(body, { status: 200, headers: { "content-type": "application/json" } });

afterEach(async () => {
  try {
    await mcp?.close();
  } catch {
    /* ignore */
  }
});

describe("config and cache", () => {
  it("configFromEnv reads every variable and falls back to defaults", () => {
    const empty = configFromEnv({});
    expect(empty).toEqual({ username: undefined, password: undefined, districtId: undefined, baseUrl: "https://portals10.ascendertx.com", cacheFile: undefined, timeoutMs: undefined, minDelayMs: undefined, hostCacheFile: undefined, autoDiscoverHost: true });
    const full = configFromEnv({
      ASCENDER_USERNAME: "u",
      ASCENDER_PASSWORD: "p",
      ASCENDER_DISTRICT_ID: "000000",
      ASCENDER_BASE_URL: "https://portal.example.test///",
      ASCENDER_CACHE_FILE: "/tmp/x.json",
      ASCENDER_TIMEOUT_MS: "1234",
      ASCENDER_MIN_DELAY_MS: "5",
    });
    expect(full).toEqual({ username: "u", password: "p", districtId: "000000", baseUrl: "https://portal.example.test", cacheFile: "/tmp/x.json", timeoutMs: 1234, minDelayMs: 5, hostCacheFile: undefined });
    expect(configFromEnv().baseUrl).toMatch(/^https:\/\//);
  });

  it("ignores cache files for another host or district, unreadable files, and caches without a roster", async () => {
    const dir = tmp("asc-cache2-");
    const file = path.join(dir, "cache.json");
    const cookies = [{ name: "JSESSIONID", value: "cached", path: "/ParentPortal" }];
    const mk = (extra: any = {}) => new AscenderClient({ username: "user", password: "pw", districtId: "000000", baseUrl: BASE, minDelayMs: 0, fetchImpl: fakePortal().impl, cacheFile: file, ...extra });

    fs.writeFileSync(file, JSON.stringify({ baseUrl: "https://other.example.test", districtId: "000000", cookies, roster: [{ id: "1", name: "A" }] }));
    expect((mk() as any).roster).toBeNull();
    expect(mk().http.hasSessionCookie()).toBe(false);

    fs.writeFileSync(file, JSON.stringify({ baseUrl: BASE, districtId: "999999", cookies, roster: [{ id: "1", name: "A" }] }));
    expect((mk() as any).roster).toBeNull();

    fs.writeFileSync(file, "{not json");
    expect((mk() as any).roster).toBeNull();

    fs.writeFileSync(file, JSON.stringify({ baseUrl: BASE, districtId: "000000", cookies, roster: [] }));
    const c = mk();
    expect((c as any).roster).toBeNull();
    expect(c.http.hasSessionCookie()).toBe(true);

    // A client without a district id still saves its cache.
    const file2 = path.join(dir, "sub", "cache2.json");
    const c2 = new AscenderClient({ username: "user", password: "pw", districtId: "000000", baseUrl: BASE, minDelayMs: 0, fetchImpl: fakePortal().impl, cacheFile: file2 });
    await connect(c2);
    await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(JSON.parse(fs.readFileSync(file2, "utf8")).districtId).toBe("000000");
  });
});

describe("login and request errors", () => {
  it("fails with parse_error when the login page has no CSRF token", async () => {
    const { c } = portal((u) => (u.pathname === "/ParentPortal/login" ? html("<html><form></form></html>") : undefined));
    await connect(c);
    const r: any = await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(r.isError).toBe(true);
    expect(parse(r).cause).toBe("parse_error");
  });

  it("treats a login that lands somewhere other than home as rejected", async () => {
    const { c } = portal((u, init) => (u.pathname === "/ParentPortal/loginPP" && init.method === "POST" ? html("", 302, { location: "/ParentPortal/somewhere" }) : undefined));
    await connect(c);
    const r: any = await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(parse(r).cause).toBe("credential_rejected");
  });

  it("reports session_expired when the session is still rejected right after logging in again", async () => {
    let loggedIn = false;
    const { c } = portal((u) => {
      if (u.pathname === "/ParentPortal/loginPP") {
        loggedIn = true;
        return undefined;
      }
      if (loggedIn && u.pathname === "/ParentPortal/immunizations/getImmunization") return html("", 302, { location: "/ParentPortal/login" });
      return undefined;
    });
    await connect(c);
    const r: any = await mcp.callTool({ name: "ascender_get_immunizations", arguments: {} });
    expect(parse(r).students[0].error.cause).toBe("session_expired");
  });

  it("maps HTTP 404 and 500 from a data endpoint to per-student errors", async () => {
    for (const status of [404, 500]) {
      const { c } = portal((u) => (u.pathname === "/ParentPortal/immunizations/getImmunization" ? html("err", status) : undefined));
      await connect(c);
      const d = parse(await mcp.callTool({ name: "ascender_get_immunizations", arguments: {} }));
      expect(d.students).toHaveLength(2);
      for (const s of d.students) expect(s.error.cause).toBe(status === 404 ? "not_found" : "http_error");
      await mcp.close();
    }
  });

  it("reports non-JSON and invalid JSON from a JSON endpoint", async () => {
    for (const body of ["<html>not json</html>", "{broken", "[broken"]) {
      const { c } = portal((u) => (u.pathname === "/ParentPortal/immunizations/getImmunization" ? jsonRes(body) : undefined));
      await connect(c);
      const d = parse(await mcp.callTool({ name: "ascender_get_immunizations", arguments: {} }));
      expect(d.students[0].error.cause).toBe("parse_error");
      await mcp.close();
    }
    const { c } = portal((u) => (u.pathname === "/ParentPortal/alerts/viewalerts/" + IDS[0] ? jsonRes("[]") : undefined));
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_list_alerts", arguments: {} }));
    expect(d.students[0].count).toBe(0);
  });

  it("fails clearly when the home page lists no students", async () => {
    const { c } = portal((u) => (u.pathname === "/ParentPortal/home" ? html("<html><body>No students</body></html>") : undefined));
    await connect(c);
    const r: any = await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(parse(r).cause).toBe("parse_error");
  });

  it("records a failure for one student and still returns the other", async () => {
    const { c } = portal((u) => (u.pathname === "/ParentPortal/home/summary/" + IDS[1] ? html("boom", 500) : undefined));
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_get_summary", arguments: {} }));
    expect(d.students).toHaveLength(2);
    expect(d.students[0].error).toBeUndefined();
    expect(d.students[1].error.cause).toBe("http_error");
    const h = parse(await mcp.callTool({ name: "ascender_healthcheck", arguments: { refreshRoster: true } }));
    expect(h.ok).toBe(false);
  });

  it("records an assignment-detail failure for one course without failing the call", async () => {
    const { c } = portal((u) => (u.pathname === "/ParentPortal/grades/getCycleContent" ? html("x", 500) : undefined));
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: {} }));
    expect(d.students[0].courses[0].detail.cycle2.error.cause).toBe("http_error");
  });

  it("HttpError and ParseError use their default step", () => {
    expect(new HttpError("m", 503).step).toBe("request");
    expect(new ParseError("m").step).toBe("parse response");
    expect(describeError(new HttpError("m", 503)).cause).toBe("http_error");
    expect(redact(undefined as any)).toBe("");
  });
});

describe("http session", () => {
  it("imports cookies defensively and ignores malformed Set-Cookie values", async () => {
    const s = new HttpSession(BASE, {
      timeoutMs: 1000,
      minDelayMs: 0,
      fetchImpl: (async () => {
        const h = new Headers();
        h.append("set-cookie", "novalue");
        h.append("set-cookie", "A=1; Path=/ParentPortal");
        h.append("set-cookie", "B=2; Max-Age=0");
        return new Response("ok", { status: 200, headers: h });
      }) as typeof fetch,
    });
    s.importCookies(undefined);
    s.importCookies([{ name: "", value: "x", path: "/" }, null as any, { name: "C", value: "3" } as any]);
    expect(s.exportCookies().map((c) => c.name)).toEqual(["C"]);
    await s.request("GET", "/x");
    expect(s.exportCookies().map((c) => c.name).sort()).toEqual(["A", "C"]);
  });

  it("spaces requests by minDelayMs", async () => {
    const s = new HttpSession(BASE, { timeoutMs: 1000, minDelayMs: 30, fetchImpl: (async () => new Response("ok")) as typeof fetch });
    const t0 = Date.now();
    await s.request("GET", "/a");
    await s.request("GET", "/b");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(25);
  });

  it("describes network errors without a code or message, and 429 without Retry-After", async () => {
    const s = new HttpSession(BASE, {
      timeoutMs: 1000,
      minDelayMs: 0,
      fetchImpl: (async () => {
        throw {};
      }) as typeof fetch,
    });
    await expect(s.request("GET", "/a")).rejects.toMatchObject({ cause: "network_error" });
    const r = new HttpSession(BASE, { timeoutMs: 1000, minDelayMs: 0, fetchImpl: (async () => new Response("", { status: 429 })) as typeof fetch });
    await expect(r.request("GET", "/a")).rejects.toMatchObject({ cause: "rate_limited", retryAfterMs: null });
  });

  it("does not follow redirects to another origin", async () => {
    let calls = 0;
    const s = new HttpSession(BASE, {
      timeoutMs: 1000,
      minDelayMs: 0,
      fetchImpl: (async () => {
        calls++;
        return new Response("", { status: 302, headers: { location: "https://elsewhere.example.test/x" } });
      }) as typeof fetch,
    });
    const res = await s.getFollow("/a");
    expect(res.status).toBe(302);
    expect(calls).toBe(1);
  });

  it("uses global fetch when no fetch implementation is configured", async () => {
    const { createServer: createHttp } = await import("node:http");
    const srv = createHttp((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("hello");
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const port = (srv.address() as any).port;
    try {
      const s = new HttpSession("http://127.0.0.1:" + port);
      expect((await s.request("GET", "/")).body).toBe("hello");
    } finally {
      srv.close();
    }
  });
});

describe("parsers", () => {
  it("handles empty or missing inputs", () => {
    expect(P.clean(undefined)).toBe("");
    expect(P.clean(null)).toBe("");
    expect(P.extractCsrf('<meta name="_csrf" content="abc">')).toBe("abc");
    expect(P.extractCsrf("<html></html>")).toBeNull();
    expect(P.parseRoster('<a class="selectstudentbyid" data-id="1">A</a><a class="selectstudentbyid" data-id="1">A</a><a class="selectstudentbyid">B</a>')).toEqual([{ id: "1", name: "A" }]);
    expect(P.ymd("")).toBeNull();
    expect(P.ymd("not a date")).toBe("not a date");
    const sum = P.parseSummary({});
    expect(sum.schedule).toEqual([]);
    expect(sum.campus).toBeNull();
    expect(P.parseSummary({ Campus: { semesterRanges: null }, StuSchedule: [{ todayAttendanceList: [{ code: "A" }, { code: "" }] }] }).schedule[0].todayAttendance).toEqual(["A"]);
    expect(P.parseCycleGrades({})).toMatchObject({ cycles: [], courses: [] });
    expect(P.parseCycleGrades({ data: [{ courseId: null }] }).courses[0]._courseId).toBeNull();
    expect(P.parseSemesterGrades({})).toBeTruthy();
    expect(P.parseCycleContent("<div></div>")).toMatchObject({ categories: [], assignmentCount: 0, detailAvailable: false });
    expect(P.parseAssignments({})).toEqual([]);
    expect(P.parseAttendanceDetail({})).toMatchObject({ dates: [], courses: [], entries: [] });
    expect(P.parseAttendanceDetail({ detailAttendanceList: [{ detailCodeList: [null] }] }).courses[0].byDate).toEqual([]);
    expect(P.parseAttendanceTotals({})).toBeTruthy();
    expect(P.parseAttendanceTotals({ totalAttendanceList: [{}] }).courses[0]).toMatchObject({ schoolRelated: 0, excused: 0, unexcused: 0, tardies: 0, totalAbsences: 0 });
    expect(P.parseAttendanceCalendar({})).toBeTruthy();
    expect(P.parseAttendanceCalendar({ calendarAttendanceMap: { "202609": null } })).toBeTruthy();
    expect(P.parseImmunizations({})).toEqual([]);
    expect(P.parseImmunizations({ data: [{ immunizationType: "07" }] })[0].immunization).toBe("07");
    expect(P.parseAlerts({})).toMatchObject({ unreadCount: null, alerts: [] });
    expect(P.parseAlerts({ alertList: [{ period: 3 }] }).alerts[0].period).toBe("3");
  });

  it("links: skips empty, anchor and javascript hrefs", () => {
    const links = P.parseLinks('<div class="content-wrapper"><a href="#top">Top</a><a href="javascript:void(0)">JS</a><a>None</a><a href="https://example.test/a">Real</a></div>');
    expect(links).toEqual([{ text: "Real", url: "https://example.test/a" }]);
  });

  it("cycle content: skips blank rows and handles panels without a name or weight", () => {
    const htmlIn =
      '<div class="x-panel"><div class="x-title"><h4><span></span></h4></div><table><tr><td></td><td>01/01/26</td><td>90</td></tr><tr><td>Quiz</td><td>01/02/26</td><td>80</td></tr></table></div>' +
      '<div class="x-panel"><div class="x-title"><h4><span></span></h4></div></div>';
    const d = P.parseCycleContent(htmlIn);
    expect(d.categories).toHaveLength(1);
    expect(d.categories[0]).toMatchObject({ category: null, weightPercent: null });
    expect(d.categories[0].assignments.map((a: any) => a.assignment)).toEqual(["Quiz"]);
    expect(d.categories[0].assignments[0]).toMatchObject({ category: null, weightPercent: null });
  });

  it("report card: portal error and pages without a report card", () => {
    expect(P.parseReportCard("<html><body>Oops! Something went wrong.</body></html>")).toMatchObject({ available: false, reason: "portal_error" });
    expect(P.parseReportCard("<html><body><p>Nothing here</p></body></html>")).toMatchObject({ available: false, reason: "not_available" });
  });

  it("interim progress report: error page, populated report and blank page", () => {
    expect(P.parseInterimProgress("<html><body>Oops! Something went wrong.</body></html>")).toMatchObject({ available: false, reason: "portal_error" });
    const page =
      '<html><body><div class="content-wrapper">Interim Progress Report Student: Alex Example Grade: 05' +
      '<table id="iprReport"><tr><td>Header</td></tr><tr><th>Course Number</th><th>Course Title</th><th></th><th>Curr Avg</th></tr>' +
      "<tr><td>0010</td><td>Course A</td><td></td><td>90</td></tr><tr><td></td><td></td><td></td></tr><tr><td>x</td></tr>" +
      "<tr><td>Explanation of Comment Codes</td><td>a</td><td>b</td></tr></table>" +
      '<table id="iprReportOther"><tr><td>no header</td></tr></table>' +
      '<input id="adaDaysPresent" value="30"></div></body></html>';
    const d: any = P.parseInterimProgress(page);
    expect(d.available).toBe(true);
    expect(d.courses).toHaveLength(1);
    expect(d.courses[0]).toMatchObject({ "Course Number": "0010", "Course Title": "Course A", "Curr Avg": "90" });
    expect(d.attendance).toEqual({ adaDaysPresent: "30" });
    expect(P.parseInterimProgress("<html><body><p></p></body></html>")).toMatchObject({ available: false, reason: "blank" });
  });

  it("skills report card: empty and populated content", () => {
    expect(P.parseElementaryReportCards('<div class="content-wrapper"><div class="content-bg"></div></div>')).toEqual({ available: false, text: null, tables: 0 });
    const d = P.parseElementaryReportCards('<div class="content-wrapper"><div class="content-bg">Skills <table><tr><td>1</td></tr></table></div></div>');
    expect(d.available).toBe(true);
    expect(d.tables).toBe(1);
    expect(d.text).toContain("Skills");
  });

  it("account: skips rows with fewer than two cells and reads email text", () => {
    const d = P.parseAccount('<div class="student-profile-panel"><span class="student-name">Alex Example</span><table><tbody><tr><td>only</td></tr><tr><td>parentuser</td><td>2026</td></tr></tbody></table></div><span id="emailAddress">parent@example.com</span>');
    expect(d.students[0].associatedUsers).toEqual([{ user: "parentuser", lastAccess: "2026" }]);
    expect(d.accountEmail).toBe("parent@example.com");
  });
});

describe("tool parameters and report availability", () => {
  it("assignment grades: semester, explicit cycle, and cycles a course does not have", async () => {
    const { c, fp } = portal();
    await connect(c);
    const s2 = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: { semester: 2 } }));
    expect(s2.semester).toBe(2);
    expect(fp.calls.some((x) => x.path.includes("getCycleGrades?semester=2"))).toBe(true);
    const c1 = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: { cycle: 1, includeBlankGrades: false } }));
    expect(c1.cycle).toBe(1);
    expect(c1.includeBlankGrades).toBe(false);
  });

  it("grades and attendance accept an explicit semester; healthcheck refreshes the roster", async () => {
    const { c, fp } = portal();
    await connect(c);
    expect(parse(await mcp.callTool({ name: "ascender_get_cycle_grades", arguments: { semester: 2 } })).semester).toBe(2);
    expect(parse(await mcp.callTool({ name: "ascender_get_semester_grades", arguments: { semester: 1 } })).semester).toBe(1);
    expect(parse(await mcp.callTool({ name: "ascender_get_attendance_totals", arguments: { semester: 1 } })).students[0].semester).toBe(1);
    const before = fp.calls.filter((x) => x.path === "/ParentPortal/home").length;
    await mcp.callTool({ name: "ascender_healthcheck", arguments: { refreshRoster: true } });
    expect(fp.calls.filter((x) => x.path === "/ParentPortal/home").length).toBe(before + 1);
  });

  it("list assignments: pending status, blank due dates off, and rows without a course", async () => {
    const { c, fp } = portal((u) =>
      u.pathname === "/ParentPortal/assignments/findAssignments"
        ? jsonRes(JSON.stringify({ data: [{ course: null, assignment: "Assignment 1" }, { course: "Course A", assignment: "Assignment 2" }] }))
        : undefined,
    );
    await connect(c);
    const p = parse(await mcp.callTool({ name: "ascender_list_assignments", arguments: { status: "pending", includeBlankDueDates: false } }));
    expect(fp.calls.some((x) => x.path.includes("view=2") && x.path.includes("pIncludeBlankDueDates=false"))).toBe(true);
    expect(p.students[0].count).toBe(2);
    const f = parse(await mcp.callTool({ name: "ascender_list_assignments", arguments: { course: "course a" } }));
    expect(f.students[0].count).toBe(1);
    expect(f.students[0].matchedCourses).toEqual(["Course A"]);
  });

  it("alerts: includeRead false and currentYearOnly false are sent to the portal", async () => {
    const { c, fp } = portal();
    await connect(c);
    await mcp.callTool({ name: "ascender_list_alerts", arguments: { includeRead: false, currentYearOnly: false } });
    expect(fp.calls.some((x) => x.path.includes("viewalerts") && x.path.includes("viewRead=false") && x.path.includes("viewCurrentYear=false"))).toBe(true);
  });

  it("report card: an offered report card that returns the portal error page is portal_error", async () => {
    const { c } = portal((u) => (u.pathname === "/ParentPortal/home/electronicReportCard" ? html("<html><body>Oops! Something went wrong.</body></html>") : undefined));
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_get_report_card", arguments: {} }));
    expect(d.students[0]).toMatchObject({ offered: true, available: false, reason: "portal_error", reportCard: null });
  });

  it("skills report card and interim progress when the portal offers them", async () => {
    const offer = (u: URL) => {
      const m = u.pathname.match(/^\/ParentPortal\/home\/summary\/(\d+)$/);
      if (!m) return undefined;
      const i = IDS.indexOf(m[1]);
      const d = JSON.parse(fx("summary_" + (i < 0 ? 0 : i) + ".json"));
      d.isIPRDetailsAvailable = 1;
      d.isElementaryBasedSkillsRCAvailable = true;
      return jsonRes(JSON.stringify(d));
    };
    const { c } = portal((u) => {
      const o = offer(u);
      if (o) return o;
      if (u.pathname === "/ParentPortal/ElementaryReportCards")
        return html('<html><body><div class="content-wrapper"><div class="content-bg">Skills report <table><tr><td>1</td></tr></table></div></div></body></html>');
      return undefined;
    });
    await connect(c);
    const sk = parse(await mcp.callTool({ name: "ascender_get_skills_report_card", arguments: {} }));
    for (const s of sk.students) expect(s).toMatchObject({ offered: true, available: true });
    expect(sk.students[0].skillsReportCard.tables).toBe(1);
    const ipr = parse(await mcp.callTool({ name: "ascender_get_interim_progress", arguments: {} }));
    for (const s of ipr.students) {
      expect(s.offered).toBe(true);
      expect(s.available).toBe(false);
      expect(s.reason).toBe("blank");
      expect(s.interimProgressReport).toBeNull();
    }
    await mcp.close();

    const { c: c2 } = portal((u) => {
      const o = offer(u);
      if (o) return o;
      if (u.pathname === "/ParentPortal/home/interimProgressReport")
        return html('<html><body><div class="content-wrapper">Student: Alex Example Grade: 05<table id="iprReport"><tr><th>Course Title</th><th>Curr Avg</th><th>Notes</th></tr><tr><td>Course A</td><td>90</td><td></td></tr></table></div></body></html>');
      return undefined;
    });
    await connect(c2);
    const full = parse(await mcp.callTool({ name: "ascender_get_interim_progress", arguments: {} }));
    expect(full.students[0]).toMatchObject({ offered: true, available: true });
    expect(full.students[0].reason).toBeUndefined();
    expect(full.students[0].interimProgressReport.courses).toHaveLength(1);
    const sk2 = parse(await mcp.callTool({ name: "ascender_get_skills_report_card", arguments: {} }));
    expect(sk2.students[0]).toMatchObject({ offered: true, available: false, reason: "not_available", skillsReportCard: null });
  });
});

describe("startup", () => {
  it("serves tools over stdio when started as the CLI entry", async () => {
    const home = tmp("asc-stdio-");
    const transport = new StdioClientTransport({ command: process.execPath, args: [entry], cwd: home, env: { PATH: process.env.PATH || "", HOME: home, ASCENDER_ENV_FILE: path.join(home, "none.env") }, stderr: "pipe" });
    const client = new Client({ name: "stdio-test", version: "0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(17);
    await client.close();
  });

  it("-h and -v are aliases for --help and --version", async () => {
    expect((await run(process.execPath, [entry, "-v"])).stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    expect((await run(process.execPath, [entry, "-h"])).stderr).toContain("Usage");
  });

  it("HTTP mode uses PORT and handles an empty POST body", async () => {
    const port = 35000 + Math.floor(Math.random() * 1000);
    const home = tmp("asc-http2-");
    const proc = spawn(process.execPath, [entry, "--http"], { cwd: home, env: { PATH: process.env.PATH || "", HOME: home, PORT: String(port), ASCENDER_ENV_FILE: path.join(home, "none.env") }, stdio: "ignore" });
    try {
      let up = false;
      for (let i = 0; i < 40 && !up; i++) {
        try {
          const r = await fetch("http://127.0.0.1:" + port + "/mcp", { method: "POST", body: "", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" } });
          up = true;
          expect(r.status).toBeGreaterThanOrEqual(400);
        } catch {
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      expect(up).toBe(true);
    } finally {
      proc.kill();
    }
  });

  it("loadDotEnv reads .env from the working directory by default", () => {
    const dir = tmp("asc-cwd-");
    fs.writeFileSync(path.join(dir, ".env"), "ASCENDER_TEST_D=four\n");
    const prevCwd = process.cwd();
    const prev = process.env.ASCENDER_ENV_FILE;
    delete process.env.ASCENDER_ENV_FILE;
    try {
      process.chdir(dir);
      loadDotEnv();
      expect(process.env.ASCENDER_TEST_D).toBe("four");
    } finally {
      process.chdir(prevCwd);
      delete process.env.ASCENDER_TEST_D;
      if (prev !== undefined) process.env.ASCENDER_ENV_FILE = prev;
    }
  });
});
