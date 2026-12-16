#!/usr/bin/env node
// Live, READ-ONLY smoke test. Starts the built MCP server over stdio and calls each tool once.
// Reads credentials from env or ./.env (ASCENDER_USERNAME + ASCENDER_PASSWORD + ASCENDER_DISTRICT_ID).
// Prints counts and shapes only: no names, grades, courses, IDs or tokens.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascender-live-"));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(here, "..", "dist", "index.js")],
  cwd: path.join(here, ".."),
  env: { ...process.env, ASCENDER_CACHE_FILE: process.env.ASCENDER_CACHE_FILE || path.join(cacheDir, "cache.json") },
  stderr: "pipe",
});
const client = new Client({ name: "ascender-mcp-live-test", version: "0.2.0" });
await client.connect(transport);
const { tools } = await client.listTools();
console.log("Server exposes " + tools.length + " tools: " + tools.map((t) => t.name).join(", ") + "\n");

const shape = (v) => {
  if (Array.isArray(v)) return "array[" + v.length + "]";
  if (v && typeof v === "object") return "object{" + Object.keys(v).length + " keys}";
  return v === null ? "null" : typeof v;
};

function summarizeStudent(s) {
  const parts = [];
  for (const [k, v] of Object.entries(s)) {
    if (k === "name" || k === "grade") continue;
    if (Array.isArray(v)) parts.push(k + "=" + v.length);
    else if (v && typeof v === "object") {
      if (v.available !== undefined) parts.push(k + ".available=" + v.available + (v.reason ? "(" + v.reason + ")" : ""));
      else if (k === "error") parts.push("error=" + v.cause);
      else parts.push(k + "={" + Object.entries(v).filter(([, x]) => typeof x !== "object" || x === null).map(([a, b]) => a + ":" + (typeof b === "number" || typeof b === "boolean" ? b : typeof b)).join(",") + "}");
    } else if (typeof v === "number" || typeof v === "boolean") parts.push(k + "=" + v);
    else if (v === null) parts.push(k + "=null");
  }
  if (Array.isArray(s.courses)) {
    const scored = s.courses.filter((c) => (c.cycleGrades || []).some((g) => g.grade)).length;
    if (s.courses.some((c) => c.cycleGrades)) parts.push("coursesWithCycleGrade=" + scored);
    const det = s.courses.reduce((n, c) => n + Object.values(c.detail || {}).reduce((m, d) => m + (d.assignmentCount || 0), 0), 0);
    if (s.courses.some((c) => c.detail)) parts.push("assignmentDetailRows=" + det);
  }
  for (const k of ["reportCard", "skillsReportCard", "interimProgressReport"]) {
    if (k in s) parts.push(k + "=" + (s[k] === null ? "null" : "present"));
  }
  if (s.reason) parts.push("reason=" + s.reason);
  return parts.join(" ");
}

const results = [];
async function call(name, args = {}) {
  const t0 = Date.now();
  try {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300000 });
    const text = r.content?.map((c) => c.text).join("\n") ?? "";
    if (r.isError) {
      let cause = "";
      try { cause = JSON.parse(text).cause + ": " + JSON.parse(text).message; } catch { cause = "error"; }
      results.push({ tool: name, status: "FAIL", info: cause.slice(0, 200) });
      return;
    }
    const d = JSON.parse(text);
    const studs = Array.isArray(d.students) ? d.students : [];
    const lines = studs.map((s, i) => "    student#" + (i + 1) + " grade=" + (s.grade ? "set" : "-") + " " + summarizeStudent(s));
    if (d.account) lines.push("    account.students=" + (d.account.students || []).length);
    if (d.stats) lines.push("    stats requests=" + d.stats.requests + " logins=" + d.stats.logins + " relogins=" + d.stats.relogins);
    results.push({ tool: name + (Object.keys(args).length ? " " + JSON.stringify(args) : ""), status: studs.length >= 1 && studs.every((s) => !s.error) ? "OK" : "PARTIAL", info: "students=" + studs.length + " " + ((Date.now() - t0) / 1000).toFixed(1) + "s", lines });
  } catch (e) {
    results.push({ tool: name, status: "FAIL", info: String(e?.message || e).slice(0, 200) });
  }
}

if (!process.env.ASCENDER_DISTRICT_ID) console.log("Note: ASCENDER_DISTRICT_ID is not set; the server will fail with config_missing.");
await call("ascender_healthcheck");
await call("ascender_list_students");
await call("ascender_get_summary");
await call("ascender_get_cycle_grades");
await call("ascender_get_cycle_grades", { semester: 2 });
await call("ascender_get_semester_grades");
await call("ascender_get_assignment_grades");
await call("ascender_get_assignment_grades", { cycle: "all" });
await call("ascender_list_assignments");
await call("ascender_list_assignments", { cycle: "all" });
await call("ascender_get_attendance_totals");
await call("ascender_get_attendance_detail");
await call("ascender_get_attendance_calendar");
await call("ascender_get_report_card");
await call("ascender_get_skills_report_card");
await call("ascender_get_interim_progress");
await call("ascender_get_immunizations");
await call("ascender_list_alerts");
await call("ascender_list_links");
await call("ascender_get_account_info");

for (const r of results) {
  console.log(r.status.padEnd(8) + r.tool + "  " + r.info);
  for (const l of r.lines || []) console.log(l);
}
await client.close();
fs.rmSync(cacheDir, { recursive: true, force: true });
process.exit(results.some((r) => r.status === "FAIL") ? 1 : 0);
