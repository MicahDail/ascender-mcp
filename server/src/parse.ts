/** HTML/JSON parsing helpers: portal responses -> clean JSON. */
import * as cheerio from "cheerio";

export const clean = (s: unknown) => String(s ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
const nul = (s: unknown) => {
  const c = clean(s);
  return c === "" ? null : c;
};

export function isLoginPage(html: string): boolean {
  return /id="inputPasswordLogin"|id="loginForm2"/.test(html);
}

export function extractCsrf(html: string): string | null {
  const m = html.match(/name="_csrf"\s+value="([^"]+)"/) || html.match(/name="_csrf"\s+content="([^"]+)"/);
  return m ? m[1] : null;
}

export interface RosterEntry {
  id: string;
  name: string;
}

/** Students listed in the sidebar (.selectstudentbyid buttons with data-id). */
export function parseRoster(html: string): RosterEntry[] {
  const $ = cheerio.load(html);
  const out: RosterEntry[] = [];
  $(".selectstudentbyid").each((_, el) => {
    const id = clean($(el).attr("data-id"));
    const name = clean($(el).text());
    if (id && !out.some((s) => s.id === id)) out.push({ id, name });
  });
  return out;
}

export function ymd(s: unknown): string | null {
  const c = clean(s);
  const m = c.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? m[1] + "-" + m[2] + "-" + m[3] : c || null;
}

function semesterRanges(ranges: any) {
  if (!ranges || typeof ranges !== "object") return [];
  return Object.values<any>(ranges).map((r) => ({
    semester: Number(r.semester),
    begin: ymd(r.begin),
    end: ymd(r.end),
    cycleEnds: [r.endCyc1, r.endCyc2, r.endCyc3].map(ymd).filter(Boolean),
  }));
}

export function campusInfo(c: any) {
  if (!c) return null;
  return {
    name: nul(c.name),
    currentSemester: c.currentSemester ?? null,
    currentCycle: c.currentCycle ?? null,
    semestersPerYear: c.semestersPerYear ?? null,
    cyclesPerSemester: c.cyclesPerSemester ?? null,
    failingGrade: c.failingGrade ?? null,
    semesterRanges: semesterRanges(c.semesterRanges),
  };
}

export function parseSummary(d: any) {
  const s = d?.Student || {};
  const schedule = (Array.isArray(d?.StuSchedule) ? d.StuSchedule : []).map((r: any) => ({
    period: nul(r.peroidId),
    course: nul(r.course),
    instructor: nul(r.instructor),
    instructorEmail: nul(r.instructorEmail),
    room: nul(r.room),
    currentAverage: nul(r.currentAverage),
    failing: !!r.currentAverageFail,
    lastUpdated: nul(r.lastUpdates),
    todayAttendance: (Array.isArray(r.todayAttendanceList) ? r.todayAttendanceList : []).map((a: any) => clean(a?.code)).filter(Boolean),
    withdrawn: !!r.withdrawn,
  }));
  return {
    student: {
      firstName: nul(s.firstName),
      lastName: nul(s.lastName),
      grade: nul(s.grade),
      unreadAlerts: s.unreadAlert ?? null,
    },
    campus: campusInfo(d?.Campus),
    reportsAvailable: {
      electronicReportCard: d?.isERCDetailsAvailable === 1 || d?.isERCDetailsAvailable === true,
      interimProgressReport: d?.isIPRDetailsAvailable === 1 || d?.isIPRDetailsAvailable === true,
      elementarySkillsReportCard: !!d?.isElementaryBasedSkillsRCAvailable,
    },
    schedule,
  };
}

export function parseCycleGrades(d: any) {
  const rows = Array.isArray(d?.data) ? d.data : [];
  return {
    cycles: Array.isArray(d?.cycleRepeat) ? d.cycleRepeat : [],
    courses: rows.map((r: any) => ({
      period: nul(r.period),
      course: nul(r.courseName),
      teacher: nul(r.teacher),
      withdrawn: !!r.withdrawn,
      withdrawalDate: nul(r.withdrawalDate),
      note: nul(r.note),
      cycleGrades: (Array.isArray(r.cycleGrades) ? r.cycleGrades : []).map((c: any) => ({
        cycle: c.cycle,
        grade: nul(c.score),
        current: !!c.isCurrentCycle,
        failing: !!c.isFailingGrade,
      })),
      _courseId: r.courseId != null ? String(r.courseId) : null,
      _assessmentType: r.assessmentType ?? 0,
    })),
  };
}

export function parseSemesterGrades(d: any) {
  const rows = Array.isArray(d?.data) ? d.data : [];
  return {
    hasExam: !!d?.isHasExam,
    courses: rows.map((r: any) => ({
      period: nul(r.period),
      course: nul(r.course),
      teacher: nul(r.teacher),
      semesterAverage: nul(r.semesterAverage),
      exam: nul(r.exam),
      finalGrade: nul(r.finalGrade),
      credits: nul(r.gredits),
      withdrawn: !!r.withdraw,
      note: nul(r.note),
    })),
  };
}

export function parseCycleContent(html: string) {
  const $ = cheerio.load(html);
  const categories: any[] = [];
  $(".x-panel").each((_, p) => {
    const h4 = $(p).find(".x-title h4").first();
    const name = clean(h4.find("span").first().text());
    const weightText = clean(h4.find("small").text());
    const wm = weightText.match(/Weight\s*([\d.]+)\s*%/i);
    const assignments: any[] = [];
    let average: string | null = null;
    $(p)
      .find("table")
      .first()
      .find("tr")
      .each((_, tr) => {
        const cells = $(tr).children("th,td");
        if (!cells.length || $(tr).children("th").length === cells.length) return;
        const first = $(cells[0]);
        if (first.attr("data-localize") === "grades.average" || first.find('[data-localize="grades.average"]').length) {
          average = nul($(cells[1]).text());
          return;
        }
        const assignment = clean(first.clone().find("[data-localize]").remove().end().text()) || clean(first.text());
        if (!assignment) return;
        assignments.push({
          assignment,
          category: name || null,
          weightPercent: wm ? Number(wm[1]) : null,
          dueDate: nul($(cells[1]).text()),
          grade: nul($(cells[2]).text()),
          late: !!clean($(cells[3]).text()),
          redo: !!clean($(cells[4]).text()),
        });
      });
    if (name || assignments.length) categories.push({ category: name || null, weightPercent: wm ? Number(wm[1]) : null, average, assignments });
  });
  const calcCells = $("table.cycle_grades tr").first().children("td");
  const calculatedGrade = calcCells.length >= 2 ? nul($(calcCells[1]).text()) : null;
  const assignmentCount = categories.reduce((n, c) => n + c.assignments.length, 0);
  return { calculatedGrade, categories, assignmentCount, detailAvailable: categories.length > 0 || calculatedGrade !== null };
}

export function parseAssignments(d: any) {
  const rows = Array.isArray(d?.data) ? d.data : [];
  return rows.map((r: any) => ({
    course: nul(r.course),
    assignment: nul(r.assignment),
    category: nul(r.category),
    dueDate: nul(r.dueDate),
    grade: nul(r.grade),
    failing: !!r.failingGrade,
    note: nul(r.assignmentNote),
  }));
}

function attCell(c: any) {
  return { code: nul(c?.code), description: nul(c?.rcardDescription), equivalent: nul(c?.rcardEquivalent), period: c?.period ?? null };
}

export function parseAttendanceDetail(d: any) {
  const rows = Array.isArray(d?.detailAttendanceList) ? d.detailAttendanceList : [];
  const dates: string[] = rows[0]?.codeHeaderList || [];
  const entries: any[] = [];
  const courses = rows.map((r: any) => {
    const periods = (r.detailCodeList || []).map((lst: any[], i: number) => {
      const items = (Array.isArray(lst) ? lst : []).map(attCell);
      for (const it of items) entries.push({ date: dates[i] ?? null, course: nul(r.course), coursePeriod: nul(r.period), ...it });
      return { date: dates[i] ?? null, codes: items };
    });
    return { period: nul(r.period), course: nul(r.course), instructor: nul(r.instructor), withdrawn: !!r.withdrawn, byDate: periods.filter((p: any) => p.codes.length) };
  });
  return { dates, courses, entries };
}

export function parseAttendanceTotals(d: any) {
  const rows = Array.isArray(d?.totalAttendanceList) ? d.totalAttendanceList : [];
  const courses = rows.map((r: any) => ({
    period: nul(r.period),
    course: nul(r.course),
    instructor: nul(r.instructor),
    schoolRelated: r.schoolRelated ?? 0,
    excused: r.excused ?? 0,
    unexcused: r.unexcused ?? 0,
    tardies: r.tardies ?? 0,
    totalAbsences: r.totalAbsences ?? 0,
    withdrawn: !!r.withdrawn,
  }));
  const sum = (k: string) => courses.reduce((n: number, c: any) => n + (Number(c[k]) || 0), 0);
  return { courses, totals: { schoolRelated: sum("schoolRelated"), excused: sum("excused"), unexcused: sum("unexcused"), tardies: sum("tardies"), totalAbsences: sum("totalAbsences") } };
}

export function parseAttendanceCalendar(d: any) {
  const map = d?.calendarAttendanceMap || {};
  const titles = d?.calendarTitleMap || {};
  const events: any[] = [];
  for (const k of Object.keys(map).sort()) {
    for (const e of Array.isArray(map[k]) ? map[k] : []) {
      events.push({ date: nul(e.start), code: nul(e.title), label: nul(e.descTitle), period: nul(e.period), course: nul(e.course) });
    }
  }
  events.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { months: Object.keys(titles).sort().map((k) => titles[k]), events };
}

export function parseImmunizations(d: any) {
  const rows = Array.isArray(d?.data) ? d.data : [];
  return rows.map((r: any) => ({
    immunization: nul(r.immunizationDescr) || nul(r.immunizationType),
    series: nul(r.seriesDescr),
    dose: nul(r.dosage),
    date: nul(r.immunizDate),
    exemption: nul(r.exemptionDescr) || nul(r.exemption),
    affidavitDate: nul(r.affidavitDate),
    reaction: nul(r.reaction),
  }));
}

export function parseAlerts(d: any) {
  const rows = Array.isArray(d?.alertList) ? d.alertList : [];
  return {
    unreadCount: d?.unreadAlertCount ?? null,
    alerts: rows.map((a: any) => ({
      date: nul(a.displayDate),
      type: nul(a.alertType),
      description: nul(a.alertDescription),
      courseId: nul(a.courseId),
      period: a.period ? String(a.period) : null,
      assignment: nul(a.assignmentName),
      gradeReceived: nul(a.gradeReceived),
      gradeThreshold: nul(a.gradeThreshold),
      attendanceDate: nul(a.attDate),
      read: !!a.read,
    })),
  };
}

export function parseLinks(html: string) {
  const $ = cheerio.load(html);
  const links: any[] = [];
  $(".content-wrapper a[href], .content a[href]").each((_, a) => {
    const href = clean($(a).attr("href"));
    if (!href || href.startsWith("#") || href.startsWith("javascript")) return;
    links.push({ text: nul($(a).text()), url: href });
  });
  return links;
}

/** Table rows with colspan/rowspan expanded so every row has one entry per column. */
function tableMatrix($: cheerio.CheerioAPI, sel: string): string[][] {
  const grid: string[][] = [];
  const occupied: boolean[][] = [];
  $(sel)
    .first()
    .find("tr")
    .each((r, tr) => {
      grid[r] = grid[r] || [];
      occupied[r] = occupied[r] || [];
      let col = 0;
      $(tr)
        .children("th,td")
        .each((_, c) => {
          while (occupied[r][col]) col++;
          const cs = Math.max(1, Number($(c).attr("colspan")) || 1);
          const rs = Math.max(1, Number($(c).attr("rowspan")) || 1);
          const text = clean($(c).text());
          for (let dr = 0; dr < rs; dr++) {
            grid[r + dr] = grid[r + dr] || [];
            occupied[r + dr] = occupied[r + dr] || [];
            for (let dc = 0; dc < cs; dc++) {
              grid[r + dr][col + dc] = dr === 0 && dc === 0 ? text : "";
              occupied[r + dr][col + dc] = true;
            }
          }
          col += cs;
        });
    });
  const width = Math.max(0, ...grid.map((g) => g.length));
  return grid.map((g) => Array.from({ length: width }, (_, i) => g[i] ?? ""));
}

export function parseReportCard(html: string) {
  const $ = cheerio.load(html);
  const main = $(".content-wrapper").length ? $(".content-wrapper") : $("body");
  const text = clean(main.text());
  if (/Oops!\s*Something went wrong/i.test(text)) return { available: false, reason: "portal_error", message: "The portal returned its error page for this student's electronic report card." };
  const gradeTable = $("table[id$='ElementaryGrades'], table[id*='Grades']").filter((_, t) => $(t).attr("id") !== "DataTables_Secondary2SemGrades");
  if (!gradeTable.length || !/Report Card/i.test(text)) return { available: false, reason: "not_available", message: "No electronic report card is shown for this student." };

  const header: Record<string, string | null> = {};
  const pick = (label: string, re: RegExp) => {
    const m = text.match(re);
    header[label] = m ? clean(m[1]) : null;
  };
  pick("semester", /\bSem:\s*(\d+)/);
  pick("cycle", /\bCyc:\s*(\d+)/);
  pick("schoolYear", /School Year:\s*([\d-]+)/);
  pick("gradeLevel", /\bGrade:\s*(\S+)\s+Address:/);
  pick("dateRun", /Date Run:\s*(.+?)\s+(Course Title|Type of Absences|$)/);
  const title = (text.match(/(Elementary Report Card|Secondary Report Card|Report Card)/) || [])[1] || null;

  const rows = tableMatrix($, "#" + gradeTable.first().attr("id"));
  const head = rows[0] || [];
  const sub = rows[1] || [];
  // Carry a colspan header (Semester1) across its sub-columns (Exam, Avg).
  let group = "";
  const columns = head.map((h, i) => {
    if (h) group = h;
    const g = h || (sub[i] && /semester/i.test(group) ? group : "");
    return clean(g + " " + (sub[i] || ""));
  });
  const courses = rows
    .slice(sub.some(Boolean) ? 2 : 1)
    .filter((r) => r.length > 2 && r[0])
    .map((r) => {
      const o: Record<string, string | null> = {};
      columns.forEach((c, i) => {
        if (c) o[c] = nul(r[i]);
      });
      return o;
    });

  const attRows = tableMatrix($, "#DataTables_ElementaryAttendance, table[id*='Attendance']");
  const attendance: any[] = [];
  if (attRows.length) {
    const ah = attRows[0];
    for (const r of attRows.slice(1)) {
      if (r.length < 2 || !r[0] || /^Note:/i.test(r[0])) continue;
      const o: Record<string, string | null> = { type: r[0] };
      ah.forEach((h, i) => {
        if (i > 0 && h) o[h] = nul(r[i]);
      });
      attendance.push(o);
    }
  }
  const narrativeRows = tableMatrix($, "#DataTables_ElementaryNarrative, table[id*='Narrative']").filter((r) => r.some(Boolean));
  return { available: true, title, ...header, columns: columns.filter(Boolean), courses, attendance, narrative: narrativeRows.slice(2).filter((r) => r.length > 1) };
}

export function parseInterimProgress(html: string) {
  const $ = cheerio.load(html);
  const main = $(".content-wrapper").length ? $(".content-wrapper") : $("body");
  const text = clean(main.text());
  if (/Oops!\s*Something went wrong/i.test(text)) return { available: false, reason: "portal_error", message: "The portal returned its error page for this student's interim progress report." };
  const student = (text.match(/Student:\s*(.*?)\s*Grade:/) || [])[1];
  const courses: any[] = [];
  $("table[id*='iprReport'], table[id*='ElementaryGrades']").each((_, t) => {
    const rows: string[][] = [];
    $(t)
      .find("tr")
      .each((_, tr) => {
        rows.push($(tr).children("th,td").map((_, c) => clean($(c).text())).get());
      });
    const hi = rows.findIndex((r) => r.includes("Course Title"));
    if (hi < 0) return;
    const head = rows[hi];
    for (const r of rows.slice(hi + 1)) {
      if (r.length < 3 || !r.some(Boolean) || /^Explanation/.test(r[0])) continue;
      const o: Record<string, string | null> = {};
      head.forEach((h, i) => {
        if (h) o[h] = nul(r[i]);
      });
      courses.push(o);
    }
  });
  const ada: Record<string, string | null> = {};
  $("input[id^='ada']").each((_, el) => {
    ada[$(el).attr("id")!] = nul($(el).attr("value"));
  });
  const available = !!clean(student) || courses.length > 0;
  return { available, ...(available ? {} : { reason: "blank", message: "The interim progress report page is blank for this student." }), courses, attendance: ada };
}

export function parseElementaryReportCards(html: string) {
  const $ = cheerio.load(html);
  const main = $(".content-wrapper .content-bg").first();
  const text = clean(main.text());
  const tables = main.find("table").length;
  return { available: text.length > 0 || tables > 0, text: text ? text.slice(0, 4000) : null, tables };
}

export function parseAccount(html: string) {
  const $ = cheerio.load(html);
  const students: any[] = [];
  $(".student-profile-panel").each((_, p) => {
    const name = clean($(p).find(".student-name").first().text());
    const associatedUsers: any[] = [];
    $(p)
      .find("table tbody tr")
      .each((_, tr) => {
        const cells = $(tr).children("td");
        if (cells.length >= 2) associatedUsers.push({ user: nul($(cells[0]).text()), lastAccess: nul($(cells[1]).text()) });
      });
    if (name) students.push({ name, associatedUsers });
  });
  const email = nul($("#emailAddress").attr("value") || $("#emailAddress").text());
  return { students, accountEmail: email };
}
