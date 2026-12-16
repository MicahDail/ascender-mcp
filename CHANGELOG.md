# Changelog

All notable changes to ascender-mcp are documented here.

## [0.3.6] - 2026-12-16

### Changed

- Replaced the "NN" shorthand in documentation and error messages with plain wording such as "portals10, portals20, and so on" and "login10, login20, and so on". Example links now use `https://portals10.ascendertx.com/ParentPortal/login?distid=XXXXXX`.
- Fixed the README contents link to the "Find your district" section.
- The API map and OpenAPI file now say the portal host and district id come from `ASCENDER_PORTAL_URL`.

## [0.3.5] - 2026-12-16

### Removed

- `ascender_get_immunizations`. The server now has 16 tools.

## [0.3.4] - 2026-12-16

### Changed

- **Breaking:** `ASCENDER_PORTAL_URL` is now the only setting for the portal host and district. Set it to your district's full Parent Portal login link, copied from the district website. The host and district id (`?distid=`) are read from it. A `login` host (`login10`, `login20`, and so on) is mapped to the `portals` host with the same number.
- **Breaking:** `ASCENDER_DISTRICT_ID`, `ASCENDER_BASE_URL` and `ASCENDER_HOST_CACHE_FILE` are no longer read. If you used them, replace them with `ASCENDER_PORTAL_URL`.
- Removed automatic host discovery and the host cache. `ascender_healthcheck` no longer reports `hostSource` or `hostProbes`; it still reports `baseUrl`.
- If `ASCENDER_PORTAL_URL` is missing, the server fails with `config_missing` before contacting the portal and says to paste the district's Parent Portal login link. It also fails with `config_missing` when the link is not a valid URL, is not an Ascender portal host (`portals10`, `portals20`, and so on, or `login10`, `login20`, and so on), has no `distid`, or when the portal says the host does not serve that district.
- Documentation explains why the portal link is needed: Ascender serves districts from numbered hosts, and the link carries both the host and the district id. Without the district, the portal will not log you in.

## [0.3.3] - 2026-12-16

### Added

- `ASCENDER_PORTAL_URL`: set it to your district's full Parent Portal login link. The portal host and district id are read from it. A `login` host (`login10`, `login20`, and so on) is mapped to the `portals` host with the same number.
- Automatic host discovery: with only `ASCENDER_DISTRICT_ID` and no host, the server checks the public login page of the numbered hosts (`portals10`, then `portals20`, then the other numbered hosts) and uses the one that serves the district, without logging in. If a configured host shows the portal's "invalid district" page, the server looks for the right host the same way.
- The resolved host is remembered in `~/.cache/ascender-mcp/hosts.json` (override with `ASCENDER_HOST_CACHE_FILE`). The file holds district ids and host names only.
- `ascender_healthcheck` reports `hostSource` (`portal_url`, `configured`, `cache`, `discovered` or `default`) and `hostProbes`.
- README section "Find your district", with Claude Desktop and Rakazo examples. The desktop extension manifest gains a "Parent Portal login link" setting.

### Changed

- `ASCENDER_DISTRICT_ID` and `ASCENDER_BASE_URL` keep working as before. The missing-district error now suggests `ASCENDER_PORTAL_URL` as well.

## [0.3.2] - 2026-12-16

### Added

- `ascender_list_assignments` has an optional `course` parameter, unset by default. It keeps only assignments whose course name contains the text, case-insensitively, for every child. It filters the single `findAssignments` response (`pCourseID=All`), so it adds no requests. Each student result now echoes `courseFilter` (null when unset) and `matchedCourses`. A filter that matches nothing returns an empty list.
- `includeBlankDueDates` still defaults to true.

## [0.3.1] - 2026-12-15

### Changed

- Restored `ascender_list_assignments` (`assignments/findAssignments`) as it was in 0.2.0, with the same parameters, parser, tests and live-test calls. Its description now says it covers past and future assignments (what is due, pending or graded), is the cheap call (1 request per child, all courses), and is the only way to see upcoming or ungraded work.
- `ascender_get_assignment_grades`: every assignment row now carries `category` and `weightPercent`, taken from the same `getCycleContent` response. Category summaries and `calculatedGrade` are kept. Its description now says it is for graded history and how the cycle grade is weighted and calculated, at 1 request per course per cycle, the same as the portal's grades page.
- `includeBlankGrades` is kept; the docs note that it showed no effect in live testing.
- 17 tools.

## [0.3.0] - 2026-12-15

### Changed

- Removed `ascender_list_assignments` (the Assignments page endpoint `assignments/findAssignments`), since `ascender_get_assignment_grades` covers the same assignments. The endpoint stays documented in the API map as known but not exposed.
- `ascender_get_assignment_grades` has a new boolean parameter `includeBlankGrades`, sent as `pShowBlankGrades`. Default `false`, matching the portal, whose blank-grades toggle starts on Hide. Set it to `true` to include ungraded or pending assignments.
- 16 tools.

## [0.2.0] - 2026-12-15

### Changed

- One tool = one data source: tools no longer blend, merge or fall back across portal endpoints; the calling agent combines tools.
- `ascender_get_grades` was split into `ascender_get_cycle_grades` (cycle grades per course), `ascender_get_semester_grades` (semester averages, exam, final, credits) and `ascender_get_assignment_grades` (assignment detail per course and cycle; optional `semester` and `cycle`, including `"all"`).
- `ascender_get_attendance` was split into `ascender_get_attendance_totals`, `ascender_get_attendance_detail` and `ascender_get_attendance_calendar`.
- `ascender_get_report_card` returns only the electronic report card. The gradebook fallback and `includeGradebookFallback` were removed. When the portal hides the Get ERC button for a student, that student gets `reportCard: null`, `available: false`, `reason: "not_offered"`.
- The skills-based report card moved out of `ascender_get_report_card` into its own tool, `ascender_get_skills_report_card`, with the same not-offered semantics.
- `ascender_get_interim_progress` returns `not_offered` without opening the page when the Get IPR button is hidden.
- Removed `ascender_get_schedule` (the schedule is part of `ascender_get_summary`, from the same endpoint).
- `ascender_list_students` returns only the roster and grade; `ascender_get_account_info` returns only the My Account page.
- A missing `ASCENDER_DISTRICT_ID` now fails fast with `config_missing` before any request. It is documented as required.

## [0.1.0] - 2026-12-15

### Added

- First release: unofficial, read-only MCP server for the Ascender Parent Portal, with 13 `ascender_` tools covering summaries, schedules, grades with assignment detail, assignments, attendance, report cards, interim progress reports, alerts, links and account info.
- Form login with CSRF token and session cookies, optional session/roster cache file (mode 600), one re-login on session expiry, and login backoff after a rejected login.
- Every tool returns all linked students: the server selects each student in turn under a lock and joins results server-side.
- stdio and optional Streamable HTTP transports, Claude Desktop manifest, offline fixture tests, live smoke test, API map and OpenAPI description.

### Fixed

- `ascender_get_report_card` no longer opens report pages whose button the portal hides for a student (Published Grades box flags); those reports are returned as `available: false`, `reason: "not_offered"`. When the electronic report card is unavailable, the student's gradebook cycle grades and assignment detail are returned as `gradebookFallback`.
