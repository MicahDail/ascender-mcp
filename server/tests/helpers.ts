/** Offline test harness: a fake Ascender portal served from scrubbed fixtures. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIX = path.join(here, "..", "fixtures");
export const fx = (name: string) => fs.readFileSync(path.join(FIX, name), "utf8");

export const BASE = "https://portal.example.test";
export const IDS = ["900001", "900002"];

export interface Call {
  method: string;
  path: string;
  student: string | null;
}

export interface FakeOptions {
  /** Number of data requests that should behave as an expired session before succeeding. */
  expireOnce?: boolean;
  rejectLogin?: boolean;
  rateLimit?: boolean;
}

/** Builds a fetch implementation that mimics the portal's session, redirects and per-student state. */
export function fakePortal(opts: FakeOptions = {}) {
  const calls: Call[] = [];
  let sessionValid = false;
  let selected: string | null = null;
  let expireNext = !!opts.expireOnce;
  let logins = 0;
  const idx = () => (selected === IDS[1] ? 1 : 0);

  const res = (status: number, body: string, headers: Record<string, string> = {}) =>
    new Response(body, { status, headers: { "content-type": "text/html", ...headers } });
  const json = (body: string) => new Response(body, { status: 200, headers: { "content-type": "application/json" } });

  const impl = (async (input: any, init: any = {}) => {
    const url = new URL(input instanceof URL ? input.href : typeof input === "string" ? input : input.url, BASE);
    const method = (init.method || "GET").toUpperCase();
    const p = url.pathname;
    calls.push({ method, path: p + url.search, student: selected });
    if (opts.rateLimit) return res(429, "slow down", { "retry-after": "30" });

    if (p === "/ParentPortal/login") return res(200, fx("login.html"), { "set-cookie": "JSESSIONID=anon; Path=/ParentPortal" });
    if (p === "/ParentPortal/loginPP" && method === "POST") {
      logins++;
      const form = new URLSearchParams(String(init.body || ""));
      if (opts.rejectLogin || form.get("username") !== "user" || form.get("password") !== "pw" || !form.get("_csrf")) {
        return res(200, fx("login.html"));
      }
      sessionValid = true;
      return res(302, "", { location: BASE + "/callback?redirect_uri=" + encodeURIComponent(BASE + "/ParentPortal/home"), "set-cookie": "JSESSIONID=good; Path=/ParentPortal" });
    }
    if (p === "/callback") return res(302, "", { location: "/ParentPortal/home" });

    if (!sessionValid || expireNext) {
      if (expireNext) {
        expireNext = false;
        sessionValid = false;
      }
      return res(302, "", { location: "/ParentPortal/login" });
    }

    const m = p.match(/^\/ParentPortal\/home\/summary\/(\d+)$/);
    if (m) {
      selected = m[1];
      const i = IDS.indexOf(m[1]);
      return json(fx("summary_" + (i < 0 ? 0 : i) + ".json"));
    }
    const i = idx();
    const sem = url.searchParams.get("semester") || url.searchParams.get("semesterId") || "1";
    if (p === "/ParentPortal/home") return res(200, fx("home.html"));
    if (p === "/ParentPortal/grades/getCycleGrades") return json(fx("s" + i + "_cyclegrades_sem" + (sem === "2" ? "2" : "1") + ".json"));
    if (p === "/ParentPortal/grades/getSemesterGrades") return json(fx("s" + i + "_semgrades_sem1.json"));
    if (p === "/ParentPortal/grades/getCycleContent") {
      const cyc = url.searchParams.get("pCycle") || "2";
      const cg = JSON.parse(fx("s" + i + "_cyclegrades_sem1.json"));
      const k = cg.data.findIndex((r: any) => String(r.courseId) === url.searchParams.get("pCourseId"));
      const name = "s" + i + "_cyclecontent_c" + cyc + "_" + Math.max(0, k) + ".html";
      return fs.existsSync(path.join(FIX, name)) ? res(200, fx(name)) : res(200, "<div></div>");
    }
    if (p === "/ParentPortal/assignments/findAssignments") {
      const cyc = url.searchParams.get("pCycle");
      return json(fx("s" + i + "_assignments_" + (cyc === "All" ? "all" : "cyc2") + ".json"));
    }
    if (p.startsWith("/ParentPortal/attendance/detailattendance/")) return json(fx("s" + (p.endsWith(IDS[1]) ? 1 : 0) + "_detailattendance_sem1.json"));
    if (p.startsWith("/ParentPortal/attendance/totalattendance/")) return json(fx("s" + (p.endsWith(IDS[1]) ? 1 : 0) + "_totalattendance_sem1.json"));
    if (p.startsWith("/ParentPortal/attendance/calendetview/")) return json(fx("s" + (p.endsWith(IDS[1]) ? 1 : 0) + "_calendetview_sem1.json"));
    if (p === "/ParentPortal/immunizations/getImmunization") return json(fx("s" + i + "_immun.json"));
    if (p.startsWith("/ParentPortal/alerts/viewalerts/")) return json(fx("s" + (p.includes(IDS[1]) ? 1 : 0) + "_alerts.json"));
    if (p === "/ParentPortal/home/electronicReportCard") return res(200, fx("s" + i + "_home_electronicReportCard.html"));
    if (p === "/ParentPortal/ElementaryReportCards") return res(200, fx("s" + i + "_ElementaryReportCards.html"));
    if (p === "/ParentPortal/home/interimProgressReport") return res(200, fx("s" + i + "_home_interimProgressReport.html"));
    if (p === "/ParentPortal/links") return res(200, fx("s" + i + "_links.html"));
    if (p === "/ParentPortal/myaccount") return res(200, fx("s" + i + "_myaccount.html"));
    return res(404, "not found");
  }) as typeof fetch;

  return { impl, calls, logins: () => logins, selected: () => selected };
}
