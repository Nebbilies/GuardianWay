# BL-068 — Manual boarding and alighting

An assigned driver can record one confirmed movement at a time on an open
trip. Both trip directions use the same endpoint. A successful response
confirms a committed observation, including when a previous response was lost.

## Record an observation

1. Use [driver trip detail or start](bl017-driver-trips-start.md) to identify
   the trip and actual vehicle. Use `effectiveAssignment.id` from detail or
   `assignment.id` from start.
2. Read `GET /api/bus-trips/{id}/passengers`. Select the student's current
   `passengers[].id` for `tripPassengerId`. A student UUID or planning allocation
   ID cannot substitute for this versioned roster entry.
3. With the vehicle stopped, confirm the student, actual movement, observation
   time and reason. Generate one UUID for this action. Submit the observation
   online. Wait for confirmation before showing it as saved.

### Request

`POST /api/bus-trips/0954df13-47a6-4edb-976b-7c9dff2cb5c8/attendance/manual`

This example uses synthetic data. The driver saw the student board at 07:05
local time. The phone also confirmed the service point.

```json
{
  "operationKey": "c2f7f607-2bf5-4516-b207-028844f96b8a",
  "tripPassengerId": "bf4f5dde-020e-4d3d-a6c1-8b27f9bb45ca",
  "expectedAssignmentId": "b79a82a1-337c-4eb8-9533-d0f654ae66a1",
  "eventKind": "BOARD",
  "occurredAt": "2026-12-15T07:05:11.250+07:00",
  "reason": "Thẻ không đọc được.",
  "tripStopId": "d60a1201-8ff0-46f8-9c8b-0d11c115bcc6"
}
```

All fields except `tripStopId` are required. Send `BOARD` or `ALIGHT` explicitly.
Use an ISO instant with a UTC designator or offset and at most three fractional
digits. The time must fall within the trip, assignment, passenger version and
any confirmed stop version, follow the preceding movement and be no later
than server entry. Reasons must contain 1–1,000 characters after trimming.

Use a saved `trip.stops[].id` only if the driver confirmed that stop. Omit
`tripStopId` otherwise. A planned stop is a suggestion. On PICKUP the usual
journey goes from the assigned service point to school. DROPOFF reverses
those endpoints. The server derives the actual assignment, vehicle, school,
student, recording account, entry time and method. The request accepts no
other properties.

### Response

HTTP 200 returns the original observation and the passenger status and
trip version seen by this transaction. The general response excludes the
reason, operation key, account and tracking details.

```json
{
  "event": {
    "id": "16ea8699-5fb7-42be-89f1-5bb79a35b54d",
    "tripId": "0954df13-47a6-4edb-976b-7c9dff2cb5c8",
    "tripPassengerId": "bf4f5dde-020e-4d3d-a6c1-8b27f9bb45ca",
    "studentId": "245040ad-3078-4210-a64d-bae1ce45642a",
    "assignmentId": "b79a82a1-337c-4eb8-9533-d0f654ae66a1",
    "vehicleId": "f88a7b12-b6f1-4f68-86b4-ab52962ad763",
    "tripStopId": "d60a1201-8ff0-46f8-9c8b-0d11c115bcc6",
    "eventKind": "BOARD",
    "method": "MANUAL_ONLINE",
    "occurredAt": "2026-12-15T00:05:11.250Z",
    "createdAt": "2026-12-15T00:05:13.405Z"
  },
  "attendanceStatus": "ON_BOARD",
  "dataVersion": 3,
  "replayed": false
}
```

## Resolve an uncertain result

If a response is lost, retry with the same key **and the same observation**.
Keep the original time, assignment, passenger, reason and stop. UUID casing,
equivalent UTC offsets and surrounding reason whitespace normalize to the
same values. A changed payload under the same school-wide key returns
`409 ATTENDANCE_OPERATION_CONFLICT`. Never silently replace that key or
toggle the action.

The table follows a trip starting at version 2. Counts concern this student's
new movements and their corresponding audit entries.

| Request | Returned event | Status | Version | Replayed | Events / audits |
|---|---|---|---|---|---|
| BOARD with A | A | ON_BOARD | 3 | false | 1 / 1 |
| Same BOARD with A | A | ON_BOARD | 3 | true | 1 / 1 |
| ALIGHT with B and a later observation time | B | ALIGHTED | 4 | false | 2 / 2 |
| Delayed retry with A | A | ALIGHTED | 4 | true | 2 / 2 |

Prefer the newest version when responses arrive out of order. Reload the
passenger manifest if uncertain. It preserves the ordered `attendance[]`
entries and roster `disposition` and adds `attendanceStatus`. An empty
history normally means `NOT_BOARDED`. Absence requires a separate decision.
Unresolved revisions, transfers or contradictory movements yield
`REVIEW_REQUIRED` and block automatic changes for affected students.

If a saved event names one student and references another student's
passenger entry on the same trip, both students require review. The
original movement stays with the recorded student. A stop or passenger
reference from another trip also flags the recorded student for review.
Retrying an event with inconsistent references returns
`409 ATTENDANCE_CONTEXT_INVALID`. Refer these cases to dispatch.

Only the original actor who still has trip access may recover a receipt,
including after completion. A reassigned former driver loses access. A
replacement driver on the same vehicle may record an alighting. A vehicle
change alone never establishes that a student transferred.

Before the trip ends, use [trip reconciliation](bl027-trip-completion.md)
to check everyone who boarded, including students outside the current
manifest. Each new movement changes the version the driver must review
before confirming the vehicle inspection.

## Errors and recovery

Read the RFC 7807 `code` field. Rejected requests make no attendance changes.

| HTTP | Code | What to do |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Check the IDs, action, timestamp, reason and allowed fields. |
| 401 / 403 | `AUTHENTICATION_ERROR` / `AUTHORIZATION_ERROR` | Sign in or check assignment with dispatch. School admins may read the roster but cannot use this command. |
| 404 | `NOT_FOUND` | Refresh the trip and roster. Refer a student outside the list to dispatch. |
| 409 | `TRIP_NOT_OPEN` / `ATTENDANCE_CONTEXT_INVALID` | Reload the actual assignment, trip and passenger version. |
| 409 | `ATTENDANCE_TIME_INVALID` | Check the clock and observation sequence. Refer a missed entry for correction. |
| 409 | `ATTENDANCE_TRANSITION_INVALID` | Check the prior movement and vehicle. Only one ordinary boarding and alighting pair is supported. |
| 409 | `ATTENDANCE_OPERATION_CONFLICT` | Investigate key reuse. Do not automatically resubmit as a new action. |
| 409 | `TRIP_VERSION_CONFLICT` / `MANIFEST_CONCURRENT_CHANGE` | Refresh and resolve the original action before retrying. |

## Persistence and boundaries

The command locks the scoped trip in a Serializable transaction, verifies
driver access and resolves an existing key before attempting a movement.
It checks the actual assignment using a start-inclusive, end-exclusive
window. One insert, one conditional OPEN trip version increment and one
`trip.attendance.recorded` audit commit together. A race on the existing
school and operation key constraint rolls back before an authorized fresh
read. No schema migration or new attendance state column is required.

The event is available to BL-028 for notifications. This command performs
no delivery, offline synchronization, card reading, out-of-list boarding,
correction, transfer, departure or trip closure. Missing observations during
a network outage follow the school's external procedure and the BL-025
correction workflow.

## Verification

Install the workspace dependencies from the repository root. Run the
following checks from `backend/` with `DATABASE_URL` set for Prisma generation.
The [CI placeholder](../.github/workflows/ci.yml) works for generation.
The integration and schema suites use disposable Docker containers.

```sh
npm run database:generate
npm run typecheck
npm run format:check
npm run lint
npm run test:architecture
npm test
npm run test:integration -- manual-attendance.integration.spec.ts
npm run test:database-schema
```

From the repository root, with mobile dependencies installed, run
`npm run test:contracts` to exercise the full backend integration suite and
the existing web and mobile contract consumers. The [manual attendance
suite](../backend/test/integration/manual-attendance.integration.spec.ts)
exercises real starts in both directions, authorized retries, denied writes,
cross-trip key collisions, rollback and competing closure.

On 2026-12-15, all 17 attendance integration tests passed within the
282-test backend integration suite. Two concurrent identical submissions
returned the same event ID and advanced the trip version once. When two
drivers used one key on different trips at the same school, one received
HTTP 200 and the other received HTTP 409 with
`ATTENDANCE_OPERATION_CONFLICT`. Only one event and audit committed.
A former driver retrying after reassignment received HTTP 403. Tests with
conflicting student and passenger IDs and with a stop from a different trip
confirmed that the API refused replay and left the event count, audit count
and trip version unchanged.

The backend also passed 108 unit tests, 77 database schema tests, the
architecture check, typecheck, build, formatting and lint. The existing
web and mobile contract consumers passed with fresh HTTP cases.
