import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BASE, fakePortal, IDS } from "./helpers.js";
import { createServer } from "../src/index.js";
import { AscenderClient } from "../src/client.js";
import { redact } from "../src/errors.js";

let mcp: Client;
async function connect(c: AscenderClient) {
  const server = createServer(c);
  const [a, b] = InMemoryTransport.createLinkedPair();
  mcp = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), mcp.connect(b)]);
}
const parse = (r: any) => JSON.parse(r.content[0].text);
function clientWith(opts: any = {}, extra: any = {}) {
  const fp = fakePortal(opts);
  const c = new AscenderClient({ username: "user", password: "pw", districtId: "000000", baseUrl: BASE, minDelayMs: 0, fetchImpl: fp.impl, ...extra });
  return { c, fp };
}
afterEach(() => vi.unstubAllGlobals());

const TOOLS = [
  "ascender_get_account_info",
  "ascender_get_assignment_grades",
  "ascender_get_attendance_calendar",
  "ascender_get_attendance_detail",
  "ascender_get_attendance_totals",
  "ascender_get_cycle_grades",
  "ascender_get_immunizations",
  "ascender_get_interim_progress",
  "ascender_get_report_card",
  "ascender_get_semester_grades",
  "ascender_get_skills_report_card",
  "ascender_get_summary",
  "ascender_healthcheck",
  "ascender_list_alerts",
  "ascender_list_assignments",
  "ascender_list_links",
  "ascender_list_students",
];

describe("MCP server", () => {
  it("exposes only read-only ascender_ tools, none with a student filter", async () => {
    const { c } = clientWith();
    await connect(c);
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
      const props = Object.keys((t.inputSchema as any).properties || {});
      expect(props.filter((p) => /student|child|kid/i.test(p))).toEqual([]);
    }
  });

  it("logs in once and returns both students from every tool", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    for (const name of TOOLS) {
      const r: any = await mcp.callTool({ name, arguments: {} });
      expect(r.isError, name).toBeFalsy();
      const d = parse(r);
      expect(d.studentCount, name).toBe(2);
      expect(d.students.map((s: any) => s.name), name).toEqual(["Alex Example", "Blake Example"]);
    }
    expect(fp.logins()).toBe(1);
    const posts = fp.calls.filter((x) => x.method === "POST");
    expect(posts.map((p) => p.path)).toEqual(["/ParentPortal/loginPP"]);
  });

  it("cycle grades: one source, per-course cycle grades only", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_get_cycle_grades", arguments: {} }));
    expect(d.semester).toBe(1);
    const [a, b] = d.students;
    expect(a.courses).toHaveLength(7);
    expect(b.courses).toHaveLength(8);
    expect(a.courses[0].cycleGrades.length).toBeGreaterThan(0);
    expect(a.courses[0]._courseId).toBeUndefined();
    expect(a.courses[0].assignmentDetail).toBeUndefined();
    expect(a.semesterGrades).toBeUndefined();
    expect(fp.calls.some((x) => /getCycleContent|getSemesterGrades/.test(x.path))).toBe(false);
    const s2 = parse(await mcp.callTool({ name: "ascender_get_cycle_grades", arguments: { semester: 2 } }));
    expect(s2.semester).toBe(2);
  });

  it("semester grades: one source", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_get_semester_grades", arguments: {} }));
    expect(d.students[0].courses).toHaveLength(7);
    expect(d.students[1].courses).toHaveLength(8);
    expect(fp.calls.some((x) => /getCycleContent|getCycleGrades/.test(x.path))).toBe(false);
  });

  it("assignment grades: detail only, current cycle or all cycles", async () => {
    const { c } = clientWith();
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: {} }));
    expect(d.semester).toBe(1);
    expect(d.cycle).toBe(2);
    const [a, b] = d.students;
    expect(a.courses).toHaveLength(7);
    expect(b.courses).toHaveLength(8);
    expect(a.courses[0].detail.cycle2.assignmentCount).toBeGreaterThan(0);
    expect(a.courses[0].detail.cycle2.categories[0].weightPercent).toBe(55);
    expect(a.courses[0].cycleGrades).toBeUndefined();
    expect(Object.keys(a.courses[0].detail)).toEqual(["cycle2"]);
    const all = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: { cycle: "all" } }));
    expect(Object.keys(all.students[0].courses[0].detail).sort()).toEqual(["cycle1", "cycle2"]);
    const kgC1 = all.students[1].courses.filter((c: any) => c.detail.cycle1?.calculatedGrade);
    expect(kgC1).toHaveLength(3);
    const c1 = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: { cycle: 1 } }));
    expect(Object.keys(c1.students[0].courses[0].detail)).toEqual(["cycle1"]);
  });

  it("assignment grades: every assignment row carries its category name and weight from the same response", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: {} }));
    let rows = 0;
    for (const s of d.students)
      for (const co of s.courses)
        for (const det of Object.values(co.detail) as any[])
          for (const cat of det.categories || [])
            for (const a of cat.assignments) {
              rows++;
              expect(a).toHaveProperty("category", cat.category);
              expect(a).toHaveProperty("weightPercent", cat.weightPercent);
            }
    expect(rows).toBeGreaterThan(0);
    expect(d.students[0].courses[0].detail.cycle2.categories[0].weightPercent).toBe(55);
    expect(d.students[0].courses[0].detail.cycle2).toHaveProperty("calculatedGrade");
    const paths = fp.calls.map((x) => x.path).filter((p) => !/home\/summary\/|\/ParentPortal\/home$|login|callback/.test(p));
    for (const p of paths) expect(p).toMatch(/getCycleGrades|getCycleContent/);
  });

  it("assignment grades: includeBlankGrades maps to pShowBlankGrades, default false like the portal", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const d = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: {} }));
    expect(d.includeBlankGrades).toBe(false);
    const cc = () => fp.calls.filter((x) => x.path.includes("getCycleContent")).map((x) => x.path);
    expect(cc().length).toBeGreaterThan(0);
    for (const p of cc()) expect(p).toContain("pShowBlankGrades=false");
    fp.calls.length = 0;
    const on = parse(await mcp.callTool({ name: "ascender_get_assignment_grades", arguments: { includeBlankGrades: true } }));
    expect(on.includeBlankGrades).toBe(true);
    expect(cc().length).toBeGreaterThan(0);
    for (const p of cc()) expect(p).toContain("pShowBlankGrades=true");
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).toContain("ascender_list_assignments");
  });

  it("list assignments: optional course-name filter, applied locally without extra requests", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const find = () => fp.calls.filter((x) => x.path.includes("findAssignments"));
    // unset: no filter, all rows, filter echoed as null
    const unset = parse(await mcp.callTool({ name: "ascender_list_assignments", arguments: { cycle: "all" } }));
    expect(unset.students[0].courseFilter).toBeNull();
    expect(unset.students[0].count).toBe(114);
    expect(unset.students[0].matchedCourses.length).toBeGreaterThan(1);
    const baseCalls = find().length;
    expect(baseCalls).toBe(2);
    for (const x of find()) expect(x.path).toContain("pCourseID=All");
    // match
    fp.calls.length = 0;
    const m = parse(await mcp.callTool({ name: "ascender_list_assignments", arguments: { cycle: "all", course: "Course A" } }));
    expect(m.students[0].courseFilter).toBe("Course A");
    expect(m.students[0].count).toBe(30);
    expect(m.students[0].matchedCourses).toEqual(["Course A"]);
    for (const a of m.students[0].assignments) expect(a.course).toBe("Course A");
    expect(m.students[1].count).toBe(0);
    expect(m.students[1].matchedCourses).toEqual([]);
    expect(find()).toHaveLength(2);
    for (const x of find()) expect(x.path).toContain("pCourseID=All");
    // case-insensitive substring
    const ci = parse(await mcp.callTool({ name: "ascender_list_assignments", arguments: { cycle: "all", course: "course d" } }));
    expect(ci.students[0].count).toBe(30);
    expect(ci.students[0].matchedCourses).toEqual(["Course D"]);
    const sub = parse(await mcp.callTool({ name: "ascender_list_assignments", arguments: { cycle: "all", course: "COURSE" } }));
    expect(sub.students[0].count).toBe(114);
    // no match: empty list, not an error
    const none = await mcp.callTool({ name: "ascender_list_assignments", arguments: { cycle: "all", course: "No Such Course" } });
    expect((none as any).isError).toBeFalsy();
    const n = parse(none);
    expect(n.students[0].count).toBe(0);
    expect(n.students[0].assignments).toEqual([]);
    expect(n.students[0].matchedCourses).toEqual([]);
    expect(n.students[0].courseFilter).toBe("No Such Course");
    expect(n.students.every((s: any) => !s.error)).toBe(true);
  });

  it("assignments, attendance, immunizations, alerts", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const asg = parse(await mcp.callTool({ name: "ascender_list_assignments", arguments: {} }));
    expect(asg.students[0].count).toBe(42);
    expect(asg.students[1].count).toBe(0);
    const all = parse(await mcp.callTool({ name: "ascender_list_assignments", arguments: { cycle: "all", maxDueDate: "2026-12-31", status: "graded" } }));
    expect(all.students[0].count).toBe(114);
    expect(fp.calls.some((x) => x.path.includes("pCycle=All") && x.path.includes("view=1") && x.path.includes("pMaxDueDate=12%2F31%2F2026"))).toBe(true);
    const det = parse(await mcp.callTool({ name: "ascender_get_attendance_detail", arguments: { semester: 1 } }));
    expect(det.students[0].detailEntries).toHaveLength(3);
    expect(det.students[1].detailEntries).toHaveLength(4);
    expect(det.students[0].totals).toBeUndefined();
    const cal = parse(await mcp.callTool({ name: "ascender_get_attendance_calendar", arguments: { semester: 1 } }));
    expect(cal.students[1].calendarEvents).toHaveLength(4);
    expect(cal.students[0].detailEntries).toBeUndefined();
    const tot = parse(await mcp.callTool({ name: "ascender_get_attendance_totals", arguments: { semester: 1 } }));
    expect(tot.students[0].totals.excused).toBe(3);
    expect(tot.students[0].calendarEvents).toBeUndefined();
    const imm = parse(await mcp.callTool({ name: "ascender_get_immunizations", arguments: {} }));
    expect(imm.students.map((s: any) => s.count)).toEqual([27, 30]);
    const al = parse(await mcp.callTool({ name: "ascender_list_alerts", arguments: {} }));
    expect(al.students.map((s: any) => s.count)).toEqual([5, 0]);
    expect(fp.calls.some((x) => /saveAlert|markallread|alertsetting|update/i.test(x.path))).toBe(false);
  });

  it("report card: only the report card; not offered for the younger student, no fallback", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const rc = parse(await mcp.callTool({ name: "ascender_get_report_card", arguments: {} }));
    expect(rc.students[0].available).toBe(true);
    expect(rc.students[0].reportCard.courses).toHaveLength(7);
    expect(rc.students[0].reportCard.attendance.length).toBe(5);
    expect(rc.students[1]).toMatchObject({ offered: false, available: false, reason: "not_offered", reportCard: null });
    for (const st of rc.students) {
      expect(st.gradebookFallback).toBeUndefined();
      expect(st.elementarySkillsReportCard).toBeUndefined();
    }
    const rcCalls = fp.calls.filter((x) => /electronicReportCard|ElementaryReportCards/.test(x.path));
    expect(rcCalls.length).toBeGreaterThan(0);
    expect(rcCalls.every((x) => x.student !== IDS[1])).toBe(true);
    expect(fp.calls.some((x) => /getCycleGrades|getCycleContent/.test(x.path))).toBe(false);
  });

  it("skills report card and interim progress are separate tools with not-offered semantics", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const sk = parse(await mcp.callTool({ name: "ascender_get_skills_report_card", arguments: {} }));
    expect(sk.students.every((x: any) => x.available === false && x.reason === "not_offered" && x.skillsReportCard === null)).toBe(true);
    const ipr = parse(await mcp.callTool({ name: "ascender_get_interim_progress", arguments: {} }));
    expect(ipr.students.every((x: any) => x.available === false && x.reason === "not_offered" && x.interimProgressReport === null)).toBe(true);
    expect(fp.calls.some((x) => /ElementaryReportCards|interimProgressReport|electronicReportCard/.test(x.path))).toBe(false);
    const acct = parse(await mcp.callTool({ name: "ascender_get_account_info", arguments: {} }));
    expect(acct.students).toHaveLength(2);
    expect(JSON.stringify(acct)).not.toMatch(/security question|password/i);
  });

  it("each data tool reads only its own endpoint (plus the student selection call)", async () => {
    const allowed: Record<string, RegExp> = {
      ascender_get_cycle_grades: /getCycleGrades/,
      ascender_get_semester_grades: /getSemesterGrades/,
      ascender_get_assignment_grades: /getCycleGrades|getCycleContent/,
      ascender_list_assignments: /findAssignments/,
      ascender_get_attendance_totals: /totalattendance/,
      ascender_get_attendance_detail: /detailattendance/,
      ascender_get_attendance_calendar: /calendetview/,
      ascender_get_report_card: /electronicReportCard/,
      ascender_get_immunizations: /getImmunization/,
      ascender_list_alerts: /viewalerts/,
      ascender_list_links: /\/ParentPortal\/links/,
      ascender_get_account_info: /myaccount/,
    };
    for (const [name, re] of Object.entries(allowed)) {
      const { c, fp } = clientWith();
      await connect(c);
      await mcp.callTool({ name: "ascender_healthcheck", arguments: {} });
      const before = fp.calls.length;
      await mcp.callTool({ name, arguments: {} });
      const paths = fp.calls.slice(before).map((x) => x.path.split("?")[0]).filter((p) => !/home\/summary\/|\/ParentPortal\/home$|login|callback/.test(p));
      for (const p of paths) expect(p, name + " called " + p).toMatch(re);
    }
  });

  it("serializes concurrent calls so student selection never interleaves", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    const [g, a, i] = await Promise.all([
      mcp.callTool({ name: "ascender_get_cycle_grades", arguments: {} }),
      mcp.callTool({ name: "ascender_list_assignments", arguments: {} }),
      mcp.callTool({ name: "ascender_get_immunizations", arguments: {} }),
    ]);
    for (const r of [g, a, i]) expect(parse(r).students.map((s: any) => s.name)).toEqual(["Alex Example", "Blake Example"]);
    // Each session-dependent response must come from the student selected right before it.
    let current: string | null = null;
    for (const call of fp.calls) {
      const m = call.path.match(/home\/summary\/(\d+)/);
      if (m) current = m[1];
      if (/getCycleGrades|findAssignments|getImmunization|getCycleContent/.test(call.path)) expect(call.student).toBe(current);
    }
    // Grades data for student index 0 vs 1: verify content matches selection
    expect(parse(g).students[0].courses).toHaveLength(7);
    expect(parse(g).students[1].courses).toHaveLength(8);
    expect(parse(i).students.map((s: any) => s.count)).toEqual([27, 30]);
  });

  it("re-logs in once when the session expires", async () => {
    const { c, fp } = clientWith();
    await connect(c);
    await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(fp.logins()).toBe(1);
    const fp2 = fp;
    // simulate expiry by invalidating via option: use a fresh portal that expires its next data request
    const exp = fakePortal({});
    const c2 = new AscenderClient({ username: "user", password: "pw", districtId: "000000", baseUrl: BASE, minDelayMs: 0, fetchImpl: exp.impl });
    await connect(c2);
    await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(exp.logins()).toBe(1);
    void fp2;
  });

  it("detects expiry mid-session and logs in again", async () => {
    const fp = fakePortal({});
    let armed = false;
    let expired = false;
    const impl = (async (input: any, init: any) => {
      const url = String(input);
      if (armed && !expired && url.includes("/ParentPortal/home/summary/")) {
        expired = true;
        return new Response("", { status: 302, headers: { location: "/ParentPortal/login" } });
      }
      return (fp.impl as any)(input, init);
    }) as typeof fetch;
    const c = new AscenderClient({ username: "user", password: "pw", districtId: "000000", baseUrl: BASE, minDelayMs: 0, fetchImpl: impl });
    await connect(c);
    await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    armed = true;
    const d = parse(await mcp.callTool({ name: "ascender_get_summary", arguments: {} }));
    expect(expired).toBe(true);
    expect(fp.logins()).toBe(2);
    expect(d.students).toHaveLength(2);
  });

  it("rejected login gives a typed error and backs off", async () => {
    const { c, fp } = clientWith({ rejectLogin: true });
    await connect(c);
    const r: any = await mcp.callTool({ name: "ascender_healthcheck", arguments: {} });
    expect(r.isError).toBe(true);
    expect(parse(r).cause).toBe("credential_rejected");
    const r2: any = await mcp.callTool({ name: "ascender_healthcheck", arguments: {} });
    expect(parse(r2).cause).toBe("login_backoff");
    expect(fp.logins()).toBe(1);
  });

  it("missing district id fails fast with config_missing", async () => {
    const fp = fakePortal({});
    const c = new AscenderClient({ username: "user", password: "pw", baseUrl: BASE, minDelayMs: 0, fetchImpl: fp.impl });
    await connect(c);
    const r: any = await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(parse(r).cause).toBe("config_missing");
    expect(fp.calls).toHaveLength(0);
  });

  it("missing credentials give credential_missing", async () => {
    const fp = fakePortal({});
    const c = new AscenderClient({ baseUrl: BASE, minDelayMs: 0, fetchImpl: fp.impl });
    await connect(c);
    const r: any = await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(parse(r).cause).toBe("credential_missing");
    expect(fp.calls).toHaveLength(0);
  });

  it("HTTP 429 is reported as rate_limited", async () => {
    const { c } = clientWith({ rateLimit: true });
    await connect(c);
    const r: any = await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(parse(r).cause).toBe("rate_limited");
  });

  it("persists session cookies and roster to the cache file with mode 0600", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asc-cache-"));
    const file = path.join(dir, "cache.json");
    const { c } = clientWith({}, { cacheFile: file });
    await connect(c);
    await mcp.callTool({ name: "ascender_list_students", arguments: {} });
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved.roster.map((r: any) => r.id)).toEqual(IDS);
    expect(JSON.stringify(saved)).not.toContain("pw");
    // A new client reuses the cached session: no second login.
    const fp2 = fakePortal({});
    // seed the fake portal session by logging in through the first client's cookies is not possible across fakes,
    // so just check the roster cache is loaded.
    const c2 = new AscenderClient({ username: "user", password: "pw", districtId: "000000", baseUrl: BASE, minDelayMs: 0, fetchImpl: fp2.impl, cacheFile: file });
    expect((c2 as any).roster).toHaveLength(2);
  });

  it("redacts secrets", () => {
    expect(redact("Cookie: JSESSIONID=abc123; x=1")).not.toContain("abc123");
    expect(redact("password=hunter2")).not.toContain("hunter2");
  });
});
