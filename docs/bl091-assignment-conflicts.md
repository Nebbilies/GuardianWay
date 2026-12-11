# BL-091 — Assignment time conflicts

The user approved the implementation plan on 2026-12-11. This implementation
adopts its proposed policy for the existing daily-trip create/edit commands.

| Rule              | Behavior                                                        |
| ----------------- | --------------------------------------------------------------- |
| Occupancy         | Half-open `[plannedStartAt, last current TripStop.plannedAt)`   |
| Buffer            | Zero; exact adjacency is allowed, including different locations |
| Blocking trips    | Same-school `PLANNED` and `OPEN`, across both directions        |
| Released trips    | `CANCELLED` and `COMPLETED`                                     |
| Planned resources | Saved `initialVehicleId` and `initialDriverId`                  |
| Running resources | Exactly one current actual assignment, effective at check time  |
| Running interval  | Saved planned interval; no indefinite live-overrun blocking     |

Saved stop times must be ordered by strictly increasing positive sequence,
nondecreasing in time, start no earlier than the planned trip start, and yield
a positive duration. Closed stop versions and mutable route duration estimates
do not define the current reservation. Missing or invalid relevant saved
evidence requires coordinator review instead of silently freeing resources.

`POST /api/bus-trips` checks fully resolved defaults/overrides. `PATCH
/api/bus-trips/:id` checks the complete proposed assignment, including retained
resources and shifted stop times. State and version guards run first. An edit
excludes its own trip. Duplicate schedule/date/direction creation retains
`TRIP_ALREADY_EXISTS`, including cancelled trips.

All checks and writes share the existing Serializable transaction and bounded
whole-transaction retry. Rejected writes leave trips, versions, stops, manifest
history, and success audits unchanged. A per-trip row lock alone cannot protect
reservations across different trips; the predicate read must remain in that
transaction. Driver validation also takes an existing exclusive account lock.

| HTTP 409 code                    | Meaning                                               |
| -------------------------------- | ----------------------------------------------------- |
| `TRIP_VEHICLE_TIME_CONFLICT`     | Vehicle is already reserved in an overlapping window  |
| `TRIP_DRIVER_TIME_CONFLICT`      | Driver is already reserved in an overlapping window   |
| `TRIP_ASSIGNMENT_WINDOW_INVALID` | Relevant saved window or actual assignment is invalid |
| `MANIFEST_CONCURRENT_CHANGE`     | Existing shared transaction retry budget exhausted    |

Vehicle conflicts take precedence when both resources conflict. New proposed
invalid times continue to use HTTP 400 validation. Existing RFC 7807 responses
carry the codes; the web form translates them in Vietnamese and English and
stays open for correction. Stale-version and non-planned-trip errors keep their
existing close/reload behavior. Conflict payloads do not expose resource labels
or other trips' details.

BL-017 start and BL-026 reassignment writers must call the exported
`requireTripAssignmentAvailability` helper in their own Serializable transaction
and maintain exactly one current actual assignment. The helper never starts or
commits a transaction. Those future commands are outside BL-091.

The `test:e2e:bl091` command requires **Windows x64**, Node.js 22.12 or later
in the 22.x line or Node.js 24 LTS, and a running Docker Desktop engine in
Linux-container mode. Ports 8100 and 3100 must be free. The shared harness
uses Windows executable paths and
`taskkill`; it does not currently support Linux, macOS, or execution inside WSL.

From the repository root in PowerShell, install the workspace dependencies,
generate the Prisma Client, install the browser and encoder caches, and run
the scenario. Prisma's config requires `DATABASE_URL` for generation. The
sample URL is only for generation, which does not connect to PostgreSQL.
The E2E harness supplies its own connection URL for its disposable database.

```powershell
npm.cmd ci
$env:DATABASE_URL = 'postgresql://gw:gw_pw@localhost:5432/guardianway_test'
npm.cmd run database:generate --workspace=@gw/backend
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $env:LOCALAPPDATA 'ms-playwright'
npx.cmd --yes playwright@1.57.0 install chromium ffmpeg
npm.cmd run test:e2e:bl091
```

The pinned [Playwright 1.57.0 browser manifest](https://github.com/microsoft/playwright/blob/v1.57.0/packages/playwright-core/browsers.json)
provides Chromium revision 1200 and FFmpeg revision 1011. The installer command
does not add Playwright to the project's dependencies. Setting the cache path
explicitly ensures installation matches the harness's fixed `%LOCALAPPDATA%`
lookup, including when a different Playwright cache was previously configured.
Verify these files exist after installation:

- `%LOCALAPPDATA%\ms-playwright\chromium-1200\chrome-win64\chrome.exe`
- `%LOCALAPPDATA%\ms-playwright\ffmpeg-1011\ffmpeg-win64.exe`

The harness selects the lexicographically last `chromium-*` cache directory;
ensure that selected directory also contains `chrome-win64\chrome.exe` if
multiple Chromium revisions are installed. FFmpeg is always loaded from the
fixed `ffmpeg-1011` directory; an encoder on `PATH` does not replace that cache.

The command runs disposable PostgreSQL/Redis smoke checks and the recorded live
browser scenario. It reuses the existing BL-064
CDP/Chromium/FFmpeg harness and writes `artifacts/bl091/`: a JSON report, verified
synthetic HTTP examples, screenshot, service logs, and `BL-091_E2E_Recording.webm`.
The scenario checks Swagger conflicts and correction, the existing web edit
form's translated error/value retention and successful save, and cancellation
release. Test data and services are isolated from the demo database.

Verification completed on 2026-12-11:

- Backend: 62 unit tests, 212 HTTP integration tests, architecture checks,
  typecheck, formatting, and lint passed. Coordinated create/create, edit/edit,
  and create/edit races reject the losing reservation without duplicate writes.
- Frontend: the full 37-test suite passed; after correcting the new Vietnamese
  strings, all three focused translation tests passed, including exact diacritics.
  Typecheck and formatting passed. Lint has three existing unused-import warnings
  in the unrelated landing hero component and no errors.
- Smoke/E2E: five smoke checks and four live browser scenarios passed. The final
  report records successful cleanup and a 36.887-second WebM recording.
- The vehicle race exposed direct `DriverAdapterError` serialization failures at
  COMMIT. The shared retry wrapper now handles SQLSTATE `40001`/`40P01` in that
  form as well as the existing Prisma-wrapped errors, with focused regression
  tests for successful retry, exhaustion, and nonretryable failures.

The recorded scenario uses webpack for the isolated Next.js development server
to avoid a Turbopack out-of-memory failure observed during verification.
