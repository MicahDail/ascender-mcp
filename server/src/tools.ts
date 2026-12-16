/**
 * All ascender_* tools. Read-only; each call returns every student's data, joined to the child server-side.
 *
 * One tool = one data source. A tool reads exactly one portal endpoint (besides the per-student
 * selection call, GET /home/summary/{id}, which every tool makes to select the student). Tools never
 * blend, merge or fall back across sources; the calling agent combines tools.
 * Exception for lookups only: ascender_get_assignment_grades first reads getCycleGrades to learn each
 * course's id and period, which the detail endpoint requires. Its output contains only the detail.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AscenderClient, type Student } from "./client.js";
import { describeError } from "./errors.js";
import * as P from "./parse.js";

type Any = Record<string, any>;

const q = (params: Record<string, string | number | boolean | undefined>) =>
  Object.entries(params)
    .map(([k, v]) => k + "=" + (v === undefined ? "" : encodeURIComponent(String(v))))
    .join("&");

function child(s: Student, summary: any) {
  const st = summary?.Student || {};
  const name = s.name || [st.firstName, st.lastName].filter(Boolean).join(" ") || "Student " + (s.index + 1);
  return { name, grade: st.grade ? String(st.grade).trim() : null };
}

function campusOf(summary: any) {
  const c = summary?.Campus || {};
  return { currentSemester: Number(c.currentSemester) || 1, currentCycle: Number(c.currentCycle) || 1 };
}

const strip = (o: Any) => {
  const { _courseId, _assessmentType, ...rest } = o;
  return rest;
};

export function registerTools(server: McpServer, client: AscenderClient) {
  const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
  const wrap =
    <T>(fn: (args: T) => Promise<unknown>) =>
    async (args: T) => {
      try {
        return ok(await client.run(() => fn(args ?? ({} as T))));
      } catch (e) {
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(describeError(e)) }] };
      }
    };
  const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
  const semester = z.number().int().min(1).max(4).optional().describe("Semester number (default: the campus's current semester)");

  /** Iterate all students; returns { students: [...], ...extra } with per-student errors isolated. */
  async function allStudents(fn: (s: Student, summary: any) => Promise<Any>, extra: Any = {}) {
    const rows = await client.forEachStudent(fn);
    return {
      studentCount: rows.length,
      students: rows.map((r) => ({
        ...child(r.student, r.summary),
        ...(r.error ? { error: describeError(r.error) } : r.result),
      })),
      ...extra,
    };
  }

  server.registerTool(
    "ascender_healthcheck",
    { title: "Health check", description: "Diagnostics: check sign-in, list all linked students (name, grade), campus current semester/cycle, and request counters. Logs in if needed.", inputSchema: { refreshRoster: z.boolean().optional().describe("Re-read the student list from the home page") }, annotations: RO },
    wrap(async ({ refreshRoster }: Any) => {
      if (refreshRoster) await client.getRoster(true);
      const data = await allStudents(async (_s, summary) => {
        const c = campusOf(summary);
        return { currentSemester: c.currentSemester, currentCycle: c.currentCycle };
      });
      return { ok: data.students.every((s: Any) => !s.error), baseUrl: client.cfg.baseUrl, districtIdConfigured: !!client.cfg.districtId, cacheFile: client.cfg.cacheFile ? "configured" : "none", ...data, stats: client.stats() };
    }),
  );

  server.registerTool(
    "ascender_list_students",
    { title: "List students", description: "All students linked to this parent account (names from the portal sidebar), with grade.", inputSchema: {}, annotations: RO },
    wrap(async () => allStudents(async () => ({}))),
  );

  server.registerTool(
    "ascender_get_summary",
    { title: "Student summaries", description: "The home-page summary (/home/summary/{id}) for all students, exactly as that endpoint returns it: student grade and unread alerts, campus term info, report-button availability flags, and the schedule with current averages.", inputSchema: {}, annotations: RO },
    wrap(async () => allStudents(async (_s, summary) => P.parseSummary(summary))),
  );

  server.registerTool(
    "ascender_get_cycle_grades",
    {
      title: "Cycle grades",
      description: "Cycle grades per course for all students for one semester, from the Grades page cycle view (getCycleGrades). Grades only; use ascender_get_assignment_grades for the assignment detail behind them.",
      inputSchema: { semester },
      annotations: RO,
    },
    wrap(async ({ semester }: Any) => {
      let used: Any = {};
      const data = await allStudents(async (_s, summary) => {
        const sem = semester ?? campusOf(summary).currentSemester;
        used = { semester: sem };
        const cg = P.parseCycleGrades(await client.getJson("/ParentPortal/grades/getCycleGrades?" + q({ semester: sem })));
        return { semester: sem, cycles: cg.cycles, courseCount: cg.courses.length, courses: cg.courses.map(strip) };
      });
      return { ...used, ...data };
    }),
  );

  server.registerTool(
    "ascender_get_semester_grades",
    {
      title: "Semester grades",
      description: "Semester averages, exam, final grade and credits per course for all students, from the Grades page semester view (getSemesterGrades).",
      inputSchema: { semester },
      annotations: RO,
    },
    wrap(async ({ semester }: Any) => {
      let used: Any = {};
      const data = await allStudents(async (_s, summary) => {
        const sem = semester ?? campusOf(summary).currentSemester;
        used = { semester: sem };
        const sg = P.parseSemesterGrades(await client.getJson("/ParentPortal/grades/getSemesterGrades?" + q({ semester: sem })));
        return { semester: sem, hasExam: sg.hasExam, courseCount: sg.courses.length, courses: sg.courses };
      });
      return { ...used, ...data };
    }),
  );

  server.registerTool(
    "ascender_get_assignment_grades",
    {
      title: "Assignment grades (cycle detail)",
      description:
        "Graded assignment history for all students, and how each cycle grade is weighted and calculated (getCycleContent, the Cycle & Semester Grades detail). Per course and cycle: category summaries (category, weightPercent, average), the assignments in each category, and calculatedGrade. Every assignment row carries its category name and that category's weightPercent, taken from the same response. Costs 1 request per course per cycle, the same as the portal's grades page, plus one course lookup per student. Defaults to the current semester and cycle. includeBlankGrades maps to the portal's blank-grades toggle (default false, like the portal), but it showed no effect in live testing. For upcoming, pending or ungraded work, and for a cheaper list, use ascender_list_assignments.",
      inputSchema: {
        semester,
        cycle: z.union([z.number().int().min(1).max(6), z.literal("all")]).optional().describe('Cycle number within the semester, or "all" for every cycle in the semester (default: the current cycle)'),
        includeBlankGrades: z.boolean().optional().describe("Include assignments that have no grade yet (ungraded or pending), sent as pShowBlankGrades. Default false, matching the portal, whose blank-grades toggle starts on Hide"),
      },
      annotations: RO,
    },
    wrap(async ({ semester, cycle, includeBlankGrades }: Any) => {
      let used: Any = {};
      const data = await allStudents(async (_s, summary) => {
        const c = campusOf(summary);
        const sem = semester ?? c.currentSemester;
        used = { semester: sem, cycle: cycle ?? c.currentCycle, includeBlankGrades: includeBlankGrades === true };
        // Lookup only: course ids and periods needed by getCycleContent.
        const cg = P.parseCycleGrades(await client.getJson("/ParentPortal/grades/getCycleGrades?" + q({ semester: sem })));
        const cycles: number[] = cycle === "all" ? (cg.cycles.length ? cg.cycles.map(Number) : [c.currentCycle]) : [Number(cycle ?? c.currentCycle)];
        const courses: Any[] = [];
        for (const course of cg.courses) {
          if (!course._courseId || course.withdrawn) continue;
          const detail: Any = {};
          for (const dc of cycles) {
            if (cg.cycles.length && !course.cycleGrades.some((g: Any) => Number(g.cycle) === dc)) continue;
            try {
              const r = await client.get("/ParentPortal/grades/getCycleContent?" + q({ pSemester: sem, pCycle: dc, pPeriod: course.period ?? "", pCourseId: course._courseId, pShowBlankGrades: includeBlankGrades === true }), true);
              detail["cycle" + dc] = P.parseCycleContent(r.body);
            } catch (e) {
              detail["cycle" + dc] = { error: describeError(e) };
            }
          }
          courses.push({ period: course.period, course: course.course, detail });
        }
        return { semester: sem, cycles, courseCount: courses.length, courses };
      });
      return { ...used, ...data };
    }),
  );

  server.registerTool(
    "ascender_list_assignments",
    {
      title: "Assignments",
      description: "Assignments for all students, past and future, from the Assignments page (findAssignments): what is due, pending or graded, with course, assignment, category, due date, grade and teacher note. The cheap call: 1 request per child for all courses. It is the only way to see upcoming or ungraded work. Filter by cycle, graded/pending status, or a latest due date. Optional course: a case-insensitive course-name substring, applied to the same single response for every child, with no extra requests; unset by default. For category weights and how a cycle grade is calculated, use ascender_get_assignment_grades.",
      inputSchema: {
        cycle: z.union([z.number().int().min(1).max(6), z.literal("all")]).optional().describe('Cycle within the semester, or "all" (default: current cycle)'),
        status: z.enum(["all", "graded", "pending"]).optional().describe('Default "all"'),
        maxDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Only assignments due on or before this date (YYYY-MM-DD)"),
        includeBlankDueDates: z.boolean().optional().describe("Include assignments with no due date (default true)"),
        course: z.string().trim().min(1).optional().describe("Optional course-name filter: keep only assignments whose course name contains this text, case-insensitively, for every child. Applied locally to the same response, so it adds no requests. Unset by default (all courses)"),
      },
      annotations: RO,
    },
    wrap(async ({ cycle, status, maxDueDate, includeBlankDueDates, course }: Any) => {
      const courseFilter: string | null = typeof course === "string" && course.trim() ? course.trim() : null;
      let used: Any = {};
      const data = await allStudents(async (_s, summary) => {
        const c = campusOf(summary);
        const cyc = cycle === "all" ? "All" : String(cycle ?? c.currentCycle);
        used = { cycle: cyc };
        const view = status === "graded" ? 1 : status === "pending" ? 2 : 0;
        const due = maxDueDate ? maxDueDate.slice(5, 7) + "/" + maxDueDate.slice(8, 10) + "/" + maxDueDate.slice(0, 4) : "";
        const list = P.parseAssignments(
          await client.getJson("/ParentPortal/assignments/findAssignments?" + q({ pCourseID: "All", pCycle: cyc, view, pMaxDueDate: due, pIncludeBlankDueDates: includeBlankDueDates === false ? "false" : "true" })),
        );
        const kept = courseFilter ? list.filter((a: Any) => String(a.course ?? "").toLowerCase().includes(courseFilter.toLowerCase())) : list;
        const matchedCourses = [...new Set(kept.map((a: Any) => a.course).filter((x: Any) => x !== null && x !== undefined))];
        return { cycle: cyc, courseFilter, matchedCourses, count: kept.length, assignments: kept };
      });
      return { ...used, ...data };
    }),
  );

  const attendanceTool = (name: string, title: string, description: string, endpoint: string, shape: (d: any) => Any) =>
    server.registerTool(
      name,
      { title, description, inputSchema: { semester }, annotations: RO },
      wrap(async ({ semester }: Any) => {
        let used: Any = {};
        const data = await allStudents(async (s, summary) => {
          const sem = semester ?? campusOf(summary).currentSemester;
          used = { semester: sem };
          const d = await client.getJson("/ParentPortal/attendance/" + endpoint + "/" + encodeURIComponent(s.id) + "?" + q({ semesterId: sem }));
          return { semester: sem, ...shape(d) };
        });
        return { ...used, ...data };
      }),
    );

  attendanceTool("ascender_get_attendance_totals", "Attendance totals", "Attendance totals per course for all students for one semester (totalattendance): school-related, excused, unexcused, tardies, total absences.", "totalattendance", (d) => {
    const t = P.parseAttendanceTotals(d);
    return { totals: t.totals, totalsByCourse: t.courses };
  });
  attendanceTool("ascender_get_attendance_detail", "Attendance detail", "Dated attendance detail for all students for one semester (detailattendance): each absence/tardy code by date, course and period.", "detailattendance", (d) => {
    const t = P.parseAttendanceDetail(d);
    return { detailDates: t.dates, count: t.entries.length, detailEntries: t.entries };
  });
  attendanceTool("ascender_get_attendance_calendar", "Attendance calendar", "Attendance calendar events for all students for one semester (calendetview).", "calendetview", (d) => {
    const t = P.parseAttendanceCalendar(d);
    return { count: t.events.length, calendarEvents: t.events };
  });

  server.registerTool(
    "ascender_get_report_card",
    {
      title: "Report cards",
      description:
        "Electronic report card for all students (course grades by grading period, attendance on the report card, narrative). When the portal does not offer a report card for a student (the Get ERC button is hidden for them), that student is returned with reportCard: null, available: false and reason not_offered, and the page is not opened. A genuine portal error page gives reason portal_error. This tool returns only the report card; use the grades tools for gradebook grades.",
      inputSchema: {},
      annotations: RO,
    },
    wrap(async () =>
      allStudents(async (_s, summary) => {
        const offered = P.parseSummary(summary).reportsAvailable.electronicReportCard;
        if (!offered) return { offered: false, available: false, reason: "not_offered", reportCard: null, message: "The portal hides the electronic report card (Get ERC) button for this student." };
        const rc: Any = P.parseReportCard((await client.get("/ParentPortal/home/electronicReportCard")).body);
        if (!rc.available) return { offered: true, available: false, reason: rc.reason, reportCard: null, message: rc.message };
        const { available, ...reportCard } = rc;
        return { offered: true, available: true, reportCard };
      }),
    ),
  );

  server.registerTool(
    "ascender_get_skills_report_card",
    {
      title: "Skills-based report cards",
      description:
        "Elementary skills-based report card for all students (ElementaryReportCards). When the portal does not offer it for a student (the Skills Based Report Card button is hidden), that student is returned with skillsReportCard: null, available: false and reason not_offered, and the page is not opened.",
      inputSchema: {},
      annotations: RO,
    },
    wrap(async () =>
      allStudents(async (_s, summary) => {
        const offered = P.parseSummary(summary).reportsAvailable.elementarySkillsReportCard;
        if (!offered) return { offered: false, available: false, reason: "not_offered", skillsReportCard: null, message: "The portal hides the Skills Based Report Card button for this student." };
        const e = P.parseElementaryReportCards((await client.get("/ParentPortal/ElementaryReportCards")).body);
        if (!e.available) return { offered: true, available: false, reason: "not_available", skillsReportCard: null };
        return { offered: true, available: true, skillsReportCard: { text: e.text, tables: e.tables } };
      }),
    ),
  );

  server.registerTool(
    "ascender_get_interim_progress",
    { title: "Interim progress reports", description: "Interim progress report (IPR) for all students. When the portal does not offer it for a student (the Get IPR button is hidden), that student is returned with interimProgressReport: null, available: false and reason not_offered. A blank report is returned as available: false, reason blank.", inputSchema: {}, annotations: RO },
    wrap(async () =>
      allStudents(async (_s, summary) => {
        const offered = P.parseSummary(summary).reportsAvailable.interimProgressReport;
        if (!offered) return { offered: false, interimProgressReport: null, available: false, reason: "not_offered" };
        const ipr: Any = P.parseInterimProgress((await client.get("/ParentPortal/home/interimProgressReport")).body);
        return { offered: true, available: ipr.available, ...(ipr.reason ? { reason: ipr.reason } : {}), interimProgressReport: ipr.available ? ipr : null };
      }),
    ),
  );

  server.registerTool(
    "ascender_get_immunizations",
    { title: "Immunizations", description: "Immunization records for all students: vaccine, series, dose, date, exemptions.", inputSchema: {}, annotations: RO },
    wrap(async () =>
      allStudents(async () => {
        const list = P.parseImmunizations(await client.getJson("/ParentPortal/immunizations/getImmunization"));
        return { count: list.length, immunizations: list };
      }),
    ),
  );

  server.registerTool(
    "ascender_list_alerts",
    {
      title: "Alerts",
      description: "Grade/assignment/attendance alerts for all students. Reading alerts here does not mark them read in the portal.",
      inputSchema: {
        includeRead: z.boolean().optional().describe("Include alerts already marked read (default true)"),
        currentYearOnly: z.boolean().optional().describe("Only the current school year (default true)"),
      },
      annotations: RO,
    },
    wrap(async ({ includeRead, currentYearOnly }: Any) =>
      allStudents(async (s) => {
        const d = await client.getJson(
          "/ParentPortal/alerts/viewalerts/" + encodeURIComponent(s.id) + "?" + q({ viewRead: includeRead === false ? "false" : "true", viewCurrentYear: currentYearOnly === false ? "false" : "true" }),
        );
        const a = P.parseAlerts(d);
        return { unreadCount: a.unreadCount, count: a.alerts.length, alerts: a.alerts };
      }),
    ),
  );

  server.registerTool(
    "ascender_list_links",
    { title: "Links", description: "Links the district posts on the Links page, for all students (often empty).", inputSchema: {}, annotations: RO },
    wrap(async () =>
      allStudents(async () => {
        const links = P.parseLinks((await client.get("/ParentPortal/links")).body);
        return { count: links.length, links };
      }),
    ),
  );

  server.registerTool(
    "ascender_get_account_info",
    { title: "Account info", description: "My Account page: linked students and the portal users associated with each. Security settings (password, security questions) are never returned.", inputSchema: {}, annotations: RO },
    wrap(async () => {
      const acct = P.parseAccount((await client.get("/ParentPortal/myaccount")).body);
      return { studentCount: acct.students.length, students: acct.students, accountEmail: acct.accountEmail };
    }),
  );
}
