# ascender-mcp

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)

An unofficial, **read-only** [Model Context Protocol](https://modelcontextprotocol.io) server for the **Ascender Parent Portal**, the parent view of the Ascender student information system used by Texas school districts (for example `https://portals10.ascendertx.com/ParentPortal/login?distid=<district>`). It gives an AI assistant 17 tools for grades and assignment detail, the assignment list, attendance, the schedule, report cards, interim progress reports, immunizations, alerts, links and account info.

> **Unofficial private API.** Ascender publishes no public API or documentation for parents. This server signs in the way the web portal does (form login with a CSRF token and session cookies) and reads the same pages and AJAX endpoints the portal reads. Ascender or a district can change any of this without notice, which can break the server. It is not affiliated with or endorsed by Ascender or any school district. Use it only with your own account and keep request volume modest.

> **Official school records.** Grades, attendance, report cards and immunizations returned here are the district's official records as shown in the parent portal. They can lag behind what teachers have entered, and the school or district is the authoritative source.

**Contents:** [Features](#features) · [Quick start](#quick-start) · [Find your district](#find-your-district) · [Configuration](#configuration) · [Tools](#tools) · [Tool reference](#tool-reference) · [How it works](#how-it-works) · [Data notes and caveats](#data-notes-and-caveats) · [Troubleshooting](#troubleshooting) · [Security and privacy](#security-and-privacy) · [Development](#development) · [Changelog and license](#changelog-and-license)

## Features

Things you can ask an assistant that has this server connected:

- **Grades:** "What are the kids' current grades in each class?" / "Which assignments pulled a grade down this cycle?"
- **Assignments:** "What assignments are due or missing?" / "List all assignments this semester."
- **Attendance:** "How many absences or tardies does each child have this semester, and on which days?"
- **Schedule:** "What classes does each child have, with which teachers?" (from the summary)
- **Report cards:** "Show the latest report card for each child."
- **Immunizations:** "Are the immunization records complete?"
- **Alerts:** "Are there any grade alerts?"

Each tool returns exactly **one** data source (one portal endpoint). Tools never blend or fall back across sources; an assistant combines tools when it needs several data points.

Every call returns data for **all** students linked to the parent account. There are no student filter parameters; the server selects each student itself and labels each result with the student's name and grade (see [All students in every call](#all-students-in-every-call)).

## Quick start

**Requirements:** Node.js 22 or newer, and an Ascender Parent Portal account (user name and password) plus your district's Parent Portal login link (see [Find your district](#find-your-district)).

### 1. Run the server with npx

No clone or build step is needed. `npx` downloads the package from npm and runs it (the process waits for an MCP client on stdin; press Ctrl+C to stop):

```bash
ASCENDER_USERNAME=your-username ASCENDER_PASSWORD=... ASCENDER_PORTAL_URL="https://portalsNN.ascendertx.com/ParentPortal/login?distid=XXXXXX" npx -y ascender-mcp
```

In normal use you do not start it by hand: your MCP client launches it, with the credentials in the client configuration (see below). Credentials can also go in a `.env` file in the working directory (see `.env.example`). The file is read from the working directory unless `ASCENDER_ENV_FILE` is set, and it never overrides variables already in the environment.

To install the `ascender-mcp` command globally instead, run `npm install -g ascender-mcp`.

**From source:** if you have a copy of the source tree, run `npm ci && npm run build` in `server/` and start the server with `node dist/index.js` (or point the client at `dist/index.js` instead of `npx`).

### Find your district

Ascender hosts districts on numbered servers, such as `portals10.ascendertx.com` or `portals20.ascendertx.com`, and picks the district from the `distid` value in the login link. The easiest setup is to copy the whole login link from your district's website:

1. Open your school district's website and find its **Parent Portal** link. It looks like `https://portals20.ascendertx.com/ParentPortal/login?distid=XXXXXX` (some districts link to `loginNN.ascendertx.com/ParentPortal/login.html?distid=XXXXXX`, which works too).
2. Set `ASCENDER_PORTAL_URL` to that link. The server reads the host and the district id from it. A `loginNN` host is mapped to the matching `portalsNN` host, which serves the portal pages.
3. Set `ASCENDER_USERNAME` and `ASCENDER_PASSWORD` to your own parent account.

If you only know the district id, set `ASCENDER_DISTRICT_ID` and leave the host unset. On the first call the server checks the public login page of each numbered host (`portals10`, then `portals20`, then the other numbered hosts from `portals01` to `portals20`) until it finds the one that shows your district, without logging in. It remembers the result in `~/.cache/ascender-mcp/hosts.json`, so later starts do not probe again. If the host you configured does not serve your district, the server looks for the right one the same way.

`ascender_healthcheck` reports the host in use (`baseUrl`) and how it was chosen (`hostSource`: `portal_url`, `configured`, `cache`, `discovered` or `default`).

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "ascender": {
      "command": "npx",
      "args": ["-y", "ascender-mcp"],
      "env": {
        "ASCENDER_USERNAME": "your-username",
        "ASCENDER_PASSWORD": "your-password",
        "ASCENDER_PORTAL_URL": "https://portalsNN.ascendertx.com/ParentPortal/login?distid=XXXXXX"
      }
    }
  }
}
```

Rakazo (same `mcpServers` shape; or with only the district id, which lets the server find the host):

```json
{
  "mcpServers": {
    "ascender": {
      "command": "npx",
      "args": ["-y", "ascender-mcp"],
      "env": {
        "ASCENDER_USERNAME": "your-username",
        "ASCENDER_PASSWORD": "your-password",
        "ASCENDER_DISTRICT_ID": "XXXXXX"
      }
    }
  }
}
```

### 2. Connect a client

The examples below run the server with `npx -y ascender-mcp`, so they need no local paths.

#### Claude Desktop: JSON config

Edit `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`; Windows: `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "ascender": {
      "command": "npx",
      "args": ["-y", "ascender-mcp"],
      "env": {
        "ASCENDER_USERNAME": "your-username",
        "ASCENDER_PASSWORD": "your-password",
        "ASCENDER_DISTRICT_ID": "000000"
      }
    }
  }
}
```

On Windows, if Claude Desktop cannot find `npx`, use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "ascender-mcp"]`.

#### Claude Code

```bash
claude mcp add ascender \
  --env ASCENDER_USERNAME=your-username \
  --env ASCENDER_PASSWORD=your-password \
  --env ASCENDER_DISTRICT_ID=000000 \
  -- npx -y ascender-mcp
```

#### OpenCode

In `opencode.json` (project) or `~/.config/opencode/opencode.json`:

```json
{
  "mcp": {
    "ascender": {
      "type": "local",
      "command": ["npx", "-y", "ascender-mcp"],
      "environment": {
        "ASCENDER_USERNAME": "your-username",
        "ASCENDER_PASSWORD": "your-password",
        "ASCENDER_DISTRICT_ID": "000000"
      },
      "enabled": true
    }
  }
}
```

#### Cursor

In `.cursor/mcp.json` (project) or `~/.cursor/mcp.json`, use the same shape as the Claude Desktop JSON config (`mcpServers`).

#### Generic stdio

Any MCP client that launches a local stdio server can run:

```text
command: npx
args:    ["-y", "ascender-mcp"]
env:     ASCENDER_USERNAME, ASCENDER_PASSWORD, ASCENDER_DISTRICT_ID
```

`npx -y ascender-mcp --help` prints usage and `--version` prints the version.

#### Streamable HTTP (optional)

```bash
npx -y ascender-mcp --http --port 3335
# listening on http://127.0.0.1:3335/mcp
```

Set the credentials as environment variables in the same shell. The HTTP transport accepts `POST /mcp` only and binds to `127.0.0.1` (localhost only). If `--port` is omitted it uses `PORT`, or 3335. It has no authentication of its own, so do not expose it beyond localhost.

#### Claude Desktop: .mcpb bundle (from source)

```bash
npm run mcpb     # writes mcpb-build/ascender-mcp-0.3.3.mcpb
```

Open the `.mcpb` file with Claude Desktop. Claude Desktop asks for the user name, password and district id and stores the password as a sensitive setting.

## Configuration

Credentials come only from environment variables or `.env`. Nothing secret, and no district, is hardcoded.

| Variable | Default | Description |
| --- | --- | --- |
| `ASCENDER_USERNAME` | none | User name for your Ascender Parent Portal account. |
| `ASCENDER_PASSWORD` | none | Password. Used only for the login form POST. |
| `ASCENDER_PORTAL_URL` | none | Your district's full Parent Portal login link, for example `https://portalsNN.ascendertx.com/ParentPortal/login?distid=XXXXXX`. The host and district id are read from it. A `loginNN.ascendertx.com` host is mapped to `portalsNN.ascendertx.com`. |
| `ASCENDER_DISTRICT_ID` | none | District id from your portal login link (`?distid=`). Needed unless `ASCENDER_PORTAL_URL` contains it. If no district is configured, the server fails with `config_missing` before contacting the portal. |
| `ASCENDER_BASE_URL` | auto | Portal host. When unset and no `ASCENDER_PORTAL_URL` is given, the server finds the numbered host that serves the district and remembers it. Set it to pin a host. |
| `ASCENDER_HOST_CACHE_FILE` | `~/.cache/ascender-mcp/hosts.json` | File that remembers which host serves each district id. It holds no credentials or cookies. |
| `ASCENDER_CACHE_FILE` | unset (memory only) | File for the session cookies and student list, so restarts reuse the session instead of logging in again. Written with mode 600. It holds session cookies, so protect it like a password. |
| `ASCENDER_TIMEOUT_MS` | `30000` | Per-request timeout in milliseconds. |
| `ASCENDER_MIN_DELAY_MS` | `350` | Minimum delay between requests to the portal. |
| `ASCENDER_ENV_FILE` | `./.env` in the working directory | Path to the `.env` file to load. |
| `PORT` | `3335` | Port for `--http` when `--port` is not given. |


## Tools

All 17 tools are read-only, return every linked student, and each reads exactly one portal endpoint. Results are minified JSON.

| Tool | Source | Description |
| --- | --- | --- |
| `ascender_healthcheck` | diagnostics | Sign-in check: all students, grades, current semester/cycle, request counters |
| `ascender_list_students` | sidebar roster | All students linked to the account, with grade |
| `ascender_get_summary` | `/home/summary/{id}` | Home summary per student: grade, unread alerts, term info, report-button flags, schedule with current averages |
| `ascender_get_cycle_grades` | `grades/getCycleGrades` | Cycle grades per course for a semester |
| `ascender_get_semester_grades` | `grades/getSemesterGrades` | Semester averages, exam, final grade and credits per course |
| `ascender_get_assignment_grades` | `grades/getCycleContent` | Graded assignment history and how each cycle grade is weighted and calculated: categories, weights, assignments (each with its category and weight), calculated cycle grade |
| `ascender_list_assignments` | `assignments/findAssignments` | Past and future assignments: what is due, pending or graded. Cheap: 1 request per child, all courses |
| `ascender_get_attendance_totals` | `attendance/totalattendance` | Attendance totals per course for a semester |
| `ascender_get_attendance_detail` | `attendance/detailattendance` | Dated attendance detail entries for a semester |
| `ascender_get_attendance_calendar` | `attendance/calendetview` | Attendance calendar events for a semester |
| `ascender_get_report_card` | `/home/electronicReportCard` | Electronic report card, or null with `not_offered` when the portal hides it for a student |
| `ascender_get_skills_report_card` | `/ElementaryReportCards` | Skills-based report card, or null with `not_offered` when the portal hides it |
| `ascender_get_interim_progress` | `/home/interimProgressReport` | Interim progress report, or null with `not_offered` when the portal hides it |
| `ascender_get_immunizations` | `immunizations/getImmunization` | Immunization records |
| `ascender_list_alerts` | `alerts/viewalerts` | Grade, assignment and attendance alerts (does not mark them read) |
| `ascender_list_links` | `/links` | Links posted by the district (often empty) |
| `ascender_get_account_info` | `/myaccount` | Linked students and associated portal users (no security settings) |

## Tool reference

Conventions:

- Each result has `studentCount` and `students`, one entry per student in the order the portal lists them, each with `name` and `grade`.
- If one student's data fails to load, that student's entry has an `error` object and the others are still returned.
- Dates are returned as the portal shows them (for example `MM/DD/YY`, `MM/DD/YYYY` or `YYYY-MM-DD`).
- Student ids are used internally and are not included in results.
- Every tool selects each student with `GET /home/summary/{id}` first. Apart from that, each tool reads only the source listed for it. `ascender_get_assignment_grades` also reads `getCycleGrades`, but only to look up the course ids and periods that the detail endpoint needs; its output contains only the detail.

### `ascender_healthcheck`

Diagnostics: checks sign-in and lists all students with grade and the campus's current semester and cycle, plus request counters.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `refreshRoster` | boolean | no | Re-read the student list from the home page |

### `ascender_list_students`

All students linked to the account, with grade. No parameters.

### `ascender_get_summary`

Per student, the parsed `/home/summary/{id}` response: `student` (first name, last name, grade, unread alerts), `campus` (name, current semester and cycle, semesters per year, cycles per semester, failing grade, semester date ranges), `reportsAvailable` (which Published Grades buttons the portal shows), and `schedule` (period, course, instructor, room, current average). No parameters.

### `ascender_get_cycle_grades`

Per student: `semester`, `cycles`, `courseCount` and `courses` (period, course, teacher, `cycleGrades` with cycle, grade, current and failing flags, withdrawn, note).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `semester` | integer | no | Semester number (default: the campus's current semester) |

### `ascender_get_semester_grades`

Per student: `semester`, `hasExam`, `courseCount` and `courses` (period, course, teacher, semester average, exam, final grade, credits).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `semester` | integer | no | Semester number (default: the campus's current semester) |

### `ascender_get_assignment_grades`

Per student: `semester`, `cycles` and `courses`, each with period, course and `detail` keyed by cycle (`cycle1`, `cycle2`, ...). Each detail has `calculatedGrade`, `categories` (category, weight percent, average, assignments with due date, grade, late and redo flags; each assignment also carries `category` and `weightPercent`), `assignmentCount`. For graded history and how the cycle grade is weighted and calculated; costs 1 request per course per cycle, the same as the portal's grades page. For upcoming, pending or ungraded work use `ascender_list_assignments` and `detailAvailable`.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `semester` | integer | no | Semester number (default: the campus's current semester) |
| `cycle` | integer or `"all"` | no | Cycle number, or `"all"` for every cycle in the semester (default: the current cycle) |
| `includeBlankGrades` | boolean | no | Include assignments that have no grade yet (ungraded or pending). Sent as `pShowBlankGrades`. Default `false`, matching the portal, whose blank-grades toggle on Cycle & Semester Grades starts on Hide. Showed no effect in live testing |

### `ascender_list_assignments`

Per student: `cycle`, `courseFilter` (the filter, or null when unset), `matchedCourses` (course names present in the returned rows), `count` and `assignments` (course, assignment, category, due date, grade, failing flag, note).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `cycle` | integer or `"all"` | no | Cycle within the semester, or `"all"` (default: current cycle) |
| `status` | string | no | `"all"` (default), `"graded"` or `"pending"` |
| `maxDueDate` | string | no | Only assignments due on or before this date (YYYY-MM-DD) |
| `includeBlankDueDates` | boolean | no | Include assignments with no due date (default true) |
| `course` | string | no | Optional course-name filter: keep only assignments whose course name contains this text, case-insensitively, for every child. Applied locally to the same single response, so it adds no requests. Unset by default (all courses). A filter that matches nothing returns an empty list |


### `ascender_get_attendance_totals`

Per student: `semester`, `totals` (school-related, excused, unexcused, tardies, total absences) and `totalsByCourse`.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `semester` | integer | no | Semester number (default: the campus's current semester) |

### `ascender_get_attendance_detail`

Per student: `semester`, `detailDates`, `count` and `detailEntries` (date, course, period, code, description).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `semester` | integer | no | Semester number (default: the campus's current semester) |

### `ascender_get_attendance_calendar`

Per student: `semester`, `count` and `calendarEvents` (date, code, label, period, course).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `semester` | integer | no | Semester number (default: the campus's current semester) |

### `ascender_get_report_card`

Per student: `offered`, `available`, and `reportCard` (title, semester, cycle, school year, grade level, columns, courses, attendance, narrative) or `null`. When the portal hides the Get ERC button for a student, the page is not opened and the student is returned with `reportCard: null`, `available: false`, `reason: "not_offered"`. A portal error page gives `reason: "portal_error"`. No gradebook data is included; call the grades tools for that. No parameters.

### `ascender_get_skills_report_card`

Per student: `offered`, `available`, and `skillsReportCard` or `null`. Hidden button: `skillsReportCard: null`, `reason: "not_offered"`. The page loads its content through a hidden form that this read-only server does not submit. No parameters.

### `ascender_get_interim_progress`

Per student: `offered`, `available`, and `interimProgressReport` or `null`. Hidden Get IPR button: `reason: "not_offered"`. A blank report: `reason: "blank"`. No parameters.

### `ascender_get_immunizations`

Per student: `count` and `immunizations` (immunization, series, dose, date, exemption, affidavit date, reaction). No parameters.

### `ascender_list_alerts`

Per student: `unreadCount`, `count` and `alerts` (date, type, description, course, period, assignment, grade received, threshold, attendance date, read flag). Reading alerts through this server does **not** mark them read in the portal.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `includeRead` | boolean | no | Include alerts already marked read (default true) |
| `currentYearOnly` | boolean | no | Only the current school year (default true) |

### `ascender_list_links`

Per student: `count` and `links` (text, url) from the Links page. No parameters.

### `ascender_get_account_info`

The My Account page: `students` (per student panel: name and associated portal users with last access) and `accountEmail`. Password and security-question settings are never returned. No parameters.

## How it works

### Sign-in and session

1. `GET /ParentPortal/login?distid=<district>` to get the CSRF token and a session cookie.
2. `POST /ParentPortal/loginPP` with `username`, `password` and `_csrf`. This is the only POST the server ever sends.
3. The portal redirects through `/callback` to `/ParentPortal/home`.

If a request is redirected to the login page, the server logs in again once and retries. After a rejected login it waits 5 minutes before trying again, so a wrong password is not retried in a loop.

### Caches

With `ASCENDER_CACHE_FILE` set, session cookies and the student list are saved (mode 600) and reused on the next start. Without it, each start logs in once.

### All students in every call

The portal keeps the selected student in the server session. For each tool call the server selects the first student (`GET /ParentPortal/home/summary/{id}`, which also returns the summary), reads that student's data, then does the same for the next student, and joins the results by student. All tool calls share one lock, so concurrent calls cannot switch students in the middle of another call.

### Request volume

Requests are spaced by `ASCENDER_MIN_DELAY_MS`. A typical call makes about 1 request per student plus the page reads; `ascender_get_assignment_grades` adds one request per course per cycle per student, plus one lookup per student.

### Errors, timeouts and retries

Errors are returned as JSON with `cause`, `step`, `message` and sometimes `fix`. Causes include `config_missing`, `credential_missing`, `credential_rejected`, `login_backoff`, `rate_limited` (HTTP 429; not retried), `timeout`, `network_error`, `session_expired`, `not_found`, `http_error` and `parse_error`. Messages are redacted.

## Data notes and caveats

- **Report cards:** the home page's Published Grades box hides report buttons per student. A report whose button is hidden is returned as `null` with `available: false`, `reason: "not_offered"`, and the page is not opened (observed for a kindergarten student, for whom all report buttons are hidden). Opening the electronic report card directly for such a student returns the portal's "Oops! Something went wrong." page, reported as `portal_error` if it happens while the button is shown. Their gradebook grades are available from `ascender_get_cycle_grades` and `ascender_get_assignment_grades`.
- **Two assignment tools:** `ascender_list_assignments` lists past and future assignments (due, pending or graded) in 1 request per child. `ascender_get_assignment_grades` gives graded history with category weights and the calculated cycle grade, at 1 request per course per cycle.
- **Ungraded assignments:** `includeBlankGrades` on `ascender_get_assignment_grades` showed no effect in live testing; use `ascender_list_assignments` with `status: "pending"` for ungraded work.
- **Assignments by cycle:** a cycle filter can return no rows for a student even when `"all"` returns some; try `cycle: "all"`.
- **Future semesters:** a semester that has not started lists courses without grades.
- **Not in this portal:** calendar, contacts and cafeteria/fees pages are not linked.
- **Online registration forms** are linked from My Account but are not read.
- **Read-only:** the server never marks alerts read, changes alert settings, saves, enrolls, updates or deletes anything.

## Troubleshooting

- `credential_missing`: set `ASCENDER_USERNAME` and `ASCENDER_PASSWORD`.
- `config_missing`: no district is configured, `ASCENDER_PORTAL_URL` could not be read or conflicts with another setting, or no numbered host serves the district id. The error's `fix` field says what to set.
- `credential_rejected`: check the user name, password and `ASCENDER_DISTRICT_ID`, and that the portal link or host matches your district.
- `login_backoff`: a login failed in the last 5 minutes; fix the credentials and wait.
- `parse_error`: the portal's page format may have changed.
- `rate_limited`: wait before retrying.

## Security and privacy

- Credentials come only from environment variables or a local `.env` file. The password is never written to disk.
- The cache file holds session cookies, which grant access to the account. It is written with mode 600.
- The server is read-only apart from the login POST.
- Data stays between your machine and the district portal, plus the MCP client you connect. The server sends no telemetry.
- Responses include children's school records. Treat tool output as private.

## Development

Run these in `server/`:

```bash
npm ci
npm run build          # TypeScript -> dist/
npm run typecheck
npm test               # build + offline tests (vitest), no network
npm run test:coverage
npm run test:live      # read-only live smoke test against your account; prints counts and shapes only
npm run mcpb           # build the Claude Desktop bundle
npm pack               # local tarball
```

The offline tests use scrubbed fixtures (fake names, ids, courses, teachers and grades) and a fake portal. `tests/sync.test.ts` checks that this README stays in sync with the code.

## Changelog and license

- API map: [docs/API-MAP.md](docs/API-MAP.md)
- OpenAPI description: [docs/openapi.yaml](docs/openapi.yaml)
- Changelog: [CHANGELOG.md](CHANGELOG.md)
- License: [MIT](LICENSE)
