# BL-017 — Driver trips and atomic start

BL-017 extends the existing daily-trip API with assigned-driver reads and a
driver-only start command. It uses the implemented BL-016 preparation edits,
BL-064 manifest helper, and BL-091 assignment-availability policy.

| Endpoint | Access | Result |
| --- | --- | --- |
| `GET /api/bus-trips` | School admin or driver | Existing admin page, or only the driver's assigned trips with database pagination |
| `GET /api/bus-trips/:id` | School admin or assigned driver | Existing admin detail, or pinned schedule/route, saved stops, actual resources, and own tracking session |
| `GET /api/bus-trips/:id/passengers` | School admin or assigned driver | Existing saved manifest, without regeneration |
| `POST /api/bus-trips/:id/start` | Assigned driver | Committed OPEN trip, initial actual assignment, and phone tracking session |

Preparation edits remain school-admin-only. After start the assigned driver
can [record attendance](bl068-manual-attendance.md) and
[reconcile and complete the trip](bl027-trip-completion.md). The start
command derives school, account, driver, vehicle and time on the server.
Driver list accepts `page`, `limit`, `sort`, `serviceDate`, `direction`
and `status`. It never accepts an ownership
override. List membership, count, detail and passenger authorization share the
same database predicate. OPEN uses the current actual assignment; terminal trips
use the final actual assignment. Ambiguous history is denied. An unavailable,
non-deleted driver can still read their authorized historical trips.

Start accepts:

```json
{
  "expectedDataVersion": 1,
  "sourceDeviceKey": "opaque-installation-identifier"
}
```

The device key is trimmed, nonempty and at most 200 characters. It identifies
the installation within the authenticated driver's context and is not an
authentication credential. BL-067 owns its client persistence and confirmation
UX; BL-018 owns GPS ingestion.

Start locks the trip and validates the selected driver, active linked account,
school and vehicle inside the existing Serializable/retry transaction.
`prepareTripManifest` then refreshes the exact-day approved assignment source,
stop mappings and capacity. The start rechecks BL-091's saved planned interval
before creating one initial `TripAssignment` and one `TrackingSession` and
conditionally transitioning the refreshed version to OPEN. A minimal
`trip.started` audit is committed with these changes. Any failure rolls back
the complete operation, including a manifest refresh.

An unchanged prepared manifest adds one trip version for start. A changed or
first-prepared manifest adds its preparation increment plus the start increment:
for example, input version 1 can return version 3. Empty prepared manifests are
valid. The saved schedule remains pinned after later schedule deactivation.
Preparation overrides made before start determine the actual resources.

| Response code | Meaning |
| --- | --- |
| `401` | Authentication is required |
| `403` | Role/profile/assignment does not authorize the operation |
| `404` | Trip is absent from the caller's school |
| `400` | Request/query is invalid |
| `409 TRIP_NOT_PLANNED` | Already started, completed, cancelled, or inconsistent started state |
| `409 TRIP_VERSION_CONFLICT` | Reload the current preparation version |
| `409 TRIP_START_CONTEXT_INVALID` | Saved resources/account/start history require coordinator review |
| Existing `MANIFEST_*` codes | Invalid source, stop mapping, capacity, or unsupported overlays |
| Existing `TRIP_*_TIME_CONFLICT` / `TRIP_ASSIGNMENT_WINDOW_INVALID` | BL-091 resource reservation conflict or invalid evidence |
| `409 MANIFEST_CONCURRENT_CHANGE` | Shared whole-transaction retry budget exhausted |

Repeating start cannot replace the phone or create additional rows/audits.
After a lost response, use an authorized detail read to resolve the stored
status and device/session binding. The mobile transport sends start once and
reports an unresolved network result; it does not queue or retry the mutation.

No GPS measurement, attendance event, pupil boarding, or school departure is
created by start. It adds no early/late grace period or indefinite running-trip
reservation. BL-091's half-open saved planned window, zero buffer and adjacency
policy remain in force. Later reassignment and trip closure must maintain or
close the actual assignment/tracking intervals through their own commands.

The mobile transport and provider/consumer contract cases are included without
adding BL-067 screens or native device APIs. Start responses and recovery
responses contain tracking details only for the assigned driver's own source.
Audits exclude raw device keys, names, contacts and whole passenger responses.

## Verification

Run from the repository root in Windows PowerShell with Node.js 22+ and Docker
Desktop in Linux-container mode:

```powershell
npm.cmd run test:contracts
npm.cmd run test:smoke:bl017
npm.cmd run test:e2e:bl017
```

The smoke run uses disposable database/Redis containers and an isolated API.
The E2E run uses the same isolation plus the existing Chromium/CDP/FFmpeg
recorder, signs in as real synthetic drivers, and executes live Swagger
list/detail/start/recovery/error operations. It produces:

- `artifacts/bl017/smoke/smoke-e2e-report.json`
- `artifacts/bl017/smoke-e2e-report.json`
- `artifacts/bl017/verified-http-cases.json`
- `artifacts/bl017/e2e-final.png`
- `artifacts/bl017/BL-017_E2E_Recording.webm`

Ports 8100 and 3100 must be free. The recorder uses the existing
`%LOCALAPPDATA%\ms-playwright` Chromium and FFmpeg caches; see the cache setup in
[BL-091 verification notes](bl091-assignment-conflicts.md).
These scripts reset only their disposable test services.

Verification completed on 2026-12-13:

- Backend: 64 unit tests, 244 HTTP integration tests (including 32 BL-017 cases),
  77 database-schema checks, architecture checks, typecheck, lint and formatting
  passed. Coordinated start/start, start/preparation, start/cancellation,
  start/regeneration and planning add/remove/move races preserve complete serial
  outcomes. Fault injection verifies full rollback after manifest refresh and
  assignment/session writes.
- Fresh provider-to-consumer gate: frontend and mobile consumer suites each
  passed both tests against the same newly generated HTTP cases. Driver cases
  are explicitly mapped to mobile. The fixture drift check passed.
- Mobile: all 58 unit tests, TypeScript, lint and formatting passed. Network-loss
  tests verify that start is sent once and an incomplete response cannot be
  presented as a confirmed start.
- Standalone smoke: all five checks passed. Recorded E2E: all four browser
  scenarios and its five smoke checks passed, with successful cleanup.
- Recording: 33-second, 1440x1000 VP8 WebM (4,012,818 bytes). The final screenshot
  shows the live OPEN manifest at version 3 with the refreshed exact-day source.
  The recording metadata and screenshot were inspected.
- The browser run exposed an admin-only default query in Swagger's shared list
  operation. Its documented query now uses the common driver-compatible fields;
  a regression assertion and the successful recorded rerun cover this fix.
