# Ascender Parent Portal: private API map

Unofficial notes on the private endpoints the Ascender Parent Portal web app uses. Ascender publishes no public parent API or documentation. Everything here was observed from one parent account on one district portal and can change without notice.

Status labels:

- **verified-live**: requested directly (read-only) and the response was parsed.
- **inferred**: seen in the portal's JavaScript or HTML but not exercised, or behavior deduced from observations.

Base URL: the numbered host in the district's Parent Portal login link, for example `https://portals10.ascendertx.com` or `https://portals20.ascendertx.com`. The server reads the host and the district id from `ASCENDER_PORTAL_URL`, which is set to that link. All paths are under `/ParentPortal`. The district is chosen by the `distid` query parameter on the login page.

## Login flow (verified-live)

The portal is a server-rendered JSP application. Authentication is a form POST plus session cookies; there is no bearer token.

1. `GET /ParentPortal/login?distid=<district>` returns the login page and sets `JSESSIONID` (path `/ParentPortal`) plus load-balancer cookies (`AWSALB`, `AWSALBCORS`). The page contains a CSRF token in a hidden `_csrf` form field and in `<meta name="_csrf">`.
2. `POST /ParentPortal/loginPP` with form fields `username`, `password` and `_csrf` (plus the cookies from step 1).
3. Success: `302` to `/callback?redirect_uri=.../ParentPortal/home&...`, which redirects to `GET /ParentPortal/home` (`200`). The callback query string carries session identifiers; treat it as secret. Session cookies observed include `JSESSIONID`, `TCCSESSIONID`, `sessionId` and district cookies.
4. Failure: the login page is shown again (no redirect to home).
5. No captcha or second factor appeared on the login form (a captcha script is loaded by the page but no widget was shown).

Session expiry (**verified-live**): without a valid session, `GET /ParentPortal/home`, the grades AJAX endpoints and `/ParentPortal/home/summary/{studentId}` return `302` to `/ParentPortal/login`. The server treats a redirect to the login page (or a login form in a `200` response) as expiry, logs in again once, and retries.

## Student selection (verified-live)

The selected student is **server-side session state**. The sidebar lists students as `button.selectstudentbyid` elements with `data-id`.

- `GET /ParentPortal/home/summary/{studentId}` selects that student in the session and returns JSON (summary, schedule, campus term info). **verified-live**
- Pages that depend on the session student (grades, assignments, report cards, links) return data for whichever student was selected last. **verified-live** (responses differed after switching students)
- Other page-specific switch endpoints exist in the JavaScript: `GET /ParentPortal/grades/selectStudent`, `GET /ParentPortal/assignments/selectStudent`, `GET /ParentPortal/home/selectStudent/{id}`. **inferred**; the server uses `/home/summary/{id}` instead.
- Attendance and alerts take the student id in the path, so they do not depend on the selection. **inferred** from the URL shape; the server still selects the student first and serializes all calls.

Because selection is shared session state, the MCP server runs every tool call under one lock: select student, read, next student. Concurrent tool calls queue.

## Endpoints

| Endpoint | Returns | Used by | Status |
| --- | --- | --- | --- |
| `GET /ParentPortal/home` | HTML; sidebar student list | roster (`ascender_list_students`) | verified-live |
| `GET /ParentPortal/home/summary/{studentId}` | JSON: `Student`, `Campus` (current semester/cycle, semester date ranges), `StuSchedule` (period, course, instructor, room, current average), report availability flags | `ascender_get_summary`; every other tool makes this call to select the student and read the current semester/cycle | verified-live |
| `GET /ParentPortal/grades/getCycleGrades?semester={n}` | JSON: `data[]` courses with `cycleGrades[]` (`cycle`, `score`, `isCurrentCycle`, `isFailingGrade`), `courseId`, `period`; `cycleRepeat` | `ascender_get_cycle_grades`; also read by `ascender_get_assignment_grades` to look up course ids and periods (not returned) | verified-live |
| `GET /ParentPortal/grades/getSemesterGrades?semester={n}` | JSON: `data[]` with `semesterAverage`, `exam`, `finalGrade`, `gredits`; `isHasExam` | `ascender_get_semester_grades` | verified-live |
| `GET /ParentPortal/grades/getCycleContent?pSemester={s}&pCycle={c}&pPeriod={p}&pCourseId={id}&pShowBlankGrades={bool}` | HTML fragment: category panels (`.x-panel`, weight), assignment tables (assignment, due date, grade, late, redo; `ascender_get_assignment_grades` copies the panel's category name and weight onto each assignment row), category average row, `table.cycle_grades` calculated grade. `pShowBlankGrades=true` includes assignments without a grade; the portal's blank-grades toggle on Cycle & Semester Grades (`#showBlankGrades`) is unchecked on load, so the portal defaults to `false` | `ascender_get_assignment_grades` (`includeBlankGrades`, default `false`) | verified-live |
| `GET /ParentPortal/grades/getCycleContent1` / `getCycleContent2` | Variants for other `assessmentType` values (skills-based) | not used (all observed courses had `assessmentType` 0) | inferred |
| `GET /ParentPortal/assignments/findAssignments?pCourseID=All&pCycle={c or All}&view={0,1,2}&pMaxDueDate={MM/DD/YYYY}&pIncludeBlankDueDates={bool}` | JSON: `data[]` (course, assignment, category, dueDate, grade, failingGrade, assignmentNote). `view`: 0 all, 1 graded, 2 pending | `ascender_list_assignments` | verified-live (`view=0`; other view values inferred) |
| `GET /ParentPortal/attendance/detailattendance/{studentId}?semesterId={n}` | JSON: `detailAttendanceList[]` per course with `codeHeaderList` dates and `detailCodeList` codes | `ascender_get_attendance_detail` | verified-live |
| `GET /ParentPortal/attendance/totalattendance/{studentId}?semesterId={n}` | JSON: `totalAttendanceList[]` per course: schoolRelated, excused, unexcused, tardies, totalAbsences | `ascender_get_attendance_totals` | verified-live |
| `GET /ParentPortal/attendance/calendetview/{studentId}?semesterId={n}` | JSON: `calendarAttendanceMap` keyed by YYYYMM, events with `start`, `title`, `descTitle`, `period`, `course` | `ascender_get_attendance_calendar` | verified-live |
| `GET /ParentPortal/home/electronicReportCard` | HTML report card (header, course grades by grading period, attendance, narrative). For the student whose summary has `isERCDetailsAvailable: 0` the portal returned its "Oops! Something went wrong." error page | `ascender_get_report_card` | verified-live |
| `GET /ParentPortal/ElementaryReportCards` | HTML; content area empty for both students. Selecting a student there submits a POST form, which the server does not do | `ascender_get_skills_report_card` | verified-live (empty) |
| `GET /ParentPortal/home/interimProgressReport` | HTML; blank template for both students | `ascender_get_interim_progress` | verified-live (blank) |
| `GET /ParentPortal/immunizations/getImmunization` | not documented | not exposed (intentionally) | known |
| `GET /ParentPortal/alerts/viewalerts/{studentId}?viewRead={bool}&viewCurrentYear={bool}` | JSON: `alertList[]`, `unreadAlertCount` | `ascender_list_alerts` | verified-live (both true) |
| `GET /ParentPortal/links` | HTML; content empty | `ascender_list_links` | verified-live (empty) |
| `GET /ParentPortal/myaccount` | HTML: student profile panels and associated portal users; also security settings, which are not returned | `ascender_get_account_info` | verified-live |
| `GET /ParentPortal/myaccount/onlineRegistrationForms?studentId=...` | Linked from My Account | not used | inferred |

## Published Grades buttons (verified-live)

The home page (`/ParentPortal/home`) has a **Published Grades** box (`#erciprDiv`) with three report buttons, linked from that page:

| Button | Element | Opens | Shown when (from `/home/summary/{studentId}`) |
| --- | --- | --- | --- |
| Get ERC | `#RcDiv` | `/ParentPortal/home/electronicReportCard` | `isERCDetailsAvailable == 1` |
| Get IPR | `#IPRDiv` | `/ParentPortal/home/interimProgressReport` | `isIPRDetailsAvailable == 1` |
| Skills Based Report Card | `#eleReportDiv` | `/ParentPortal/ElementaryReportCards` | `isElementaryBasedSkillsRCAvailable` is true |

Logic in `js/pages/summary.js`: on each student switch the page hides all three buttons, then shows each one whose flag is set. If `isERCDetailsAvailable`, `isIPRDetailsAvailable`, `isElementaryBasedSkillsRCAvailable` and `isSSOAvailable` are all falsy, the whole box is hidden. Observed: the grade 05 student has ERC 1, IPR 0, skills false, SSO true, so only Get ERC shows (plus Texas Assessment). The kindergarten student has all four falsy, so no report button and no Published Grades box is shown. The saved home pages for each selected student match this.

Each report has its own tool, which follows its own flag: `ascender_get_report_card` (Get ERC), `ascender_get_skills_report_card` (Skills Based Report Card) and `ascender_get_interim_progress` (Get IPR). A report whose button is hidden is not opened; that student is returned with the report field set to `null`, `available: false`, `reason: "not_offered"`. A portal error page on an offered report gives `reason: "portal_error"`. These tools never substitute gradebook data; gradebook grades come from the grades tools.

## Tool to endpoint mapping (0.3.1)

Rule: each tool returns exactly one data source. Tools never blend, merge or fall back across endpoints; the calling agent combines tools.

| Tool | Endpoint |
| --- | --- |
| `ascender_healthcheck` | diagnostics (roster + summary selection) |
| `ascender_list_students` | `/ParentPortal/home` sidebar roster (grade from the summary selection) |
| `ascender_get_summary` | `/home/summary/{studentId}` |
| `ascender_get_cycle_grades` | `grades/getCycleGrades` |
| `ascender_get_semester_grades` | `grades/getSemesterGrades` |
| `ascender_get_assignment_grades` | `grades/getCycleContent` (course ids and periods looked up from `getCycleGrades`, not returned) |
| `ascender_list_assignments` | `assignments/findAssignments`  Optional `course` filter is applied locally to the parsed response (case-insensitive course-name substring); `pCourseID` stays `All`, so no extra requests |
| `ascender_get_attendance_totals` | `attendance/totalattendance/{studentId}` |
| `ascender_get_attendance_detail` | `attendance/detailattendance/{studentId}` |
| `ascender_get_attendance_calendar` | `attendance/calendetview/{studentId}` |
| `ascender_get_report_card` | `/home/electronicReportCard` |
| `ascender_get_skills_report_card` | `/ElementaryReportCards` |
| `ascender_get_interim_progress` | `/home/interimProgressReport` |
| `ascender_list_alerts` | `alerts/viewalerts/{studentId}` |
| `ascender_list_links` | `/links` |
| `ascender_get_account_info` | `/myaccount` |

0.3.1: `ascender_list_assignments` restored (removed in 0.3.0). `ascender_get_assignment_grades` adds `category` and `weightPercent` to every assignment row, from the same `getCycleContent` response.

Removed in 0.2.0: `ascender_get_grades` (split), `ascender_get_attendance` (split), `ascender_get_schedule` (the schedule is part of the summary).

Login requires the district id, which comes from the `distid` value in `ASCENDER_PORTAL_URL`. If `ASCENDER_PORTAL_URL` is missing or has no `distid`, the server fails fast with `config_missing` before any request. Without `distid` on the login page, the login POST redirects to `/ParentPortal/login.html`.

## Not called (writes or state changes)

`saveAlert`, `markallread`, `alertsetting`, `updateAlertPreferences`, the elementary report card POST form, password/email/security updates on My Account, online registration forms, and logout form POSTs. The only POST the server sends is the login.

## Not present in this portal

No calendar, contacts, or cafeteria/fees pages were linked from the portal navigation.

## Pagination

None observed. List endpoints return the full list for the selected student and filter.
