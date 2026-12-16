# BL-027 — Reconcile and complete a bus trip

Use this flow at school for PICKUP and after the drop-off points for DROPOFF.
The assigned driver checks each student who boarded and inspects the actual
vehicle before confirming. School administrators can review discrepancies and
read the saved result. Only the current driver can submit completion.

## Review the open trip

Call `GET /api/bus-trips/{id}/reconciliation` without query parameters. This
read does not save a check. It returns the trip, its current assignment,
`vehiclesToCheck`, students with evidence and a summary. Each student has a
minimal identity, the original boarding passenger ID when verified, ordered
movements, attendance status and a nullable blocking code.

| Status | Driver action |
|---|---|
| `ON_BOARD` | Check the outstanding boarding in person. Record an observed alighting through [manual attendance](bl068-manual-attendance.md) if appropriate. |
| `REVIEW_REQUIRED` | Contact dispatch about conflicting evidence, corrections, transfers or an invalid event sequence. |
| `ALIGHTED` | The student has a matched boarding and alighting. No further movement is needed. |

The check covers events across passenger versions and students outside the
current roster. It pairs movements for the same student on the same actual
vehicle. Two students cannot offset each other's movements. A missing boarding
does not establish absence. Never create a movement just to clear a warning.

For example, one boarding on a trip started at version 2 produces this
`summary` at version 3.

```json
{
  "reconciledCount": 0,
  "onBoardCount": 1,
  "reviewRequiredCount": 0,
  "readyForVehicleCheck": false,
  "vehicleCheckConfirmed": false
}
```

Once the driver records that student's observed alighting, reload the
preview. Both blocking counts must be zero. Even an empty ride requires
inspection. Inspect every vehicle listed for the reviewed trip. A change of
driver alone can preserve the same vehicle. A vehicle change cannot establish
that a student transferred.

## Confirm completion

Send `POST /api/bus-trips/{id}/complete` with the reviewed `trip.dataVersion`,
`assignment.id` and an explicit boolean confirmation. These examples use
synthetic identifiers.

```json
{
  "expectedDataVersion": 4,
  "expectedAssignmentId": "b79a82a1-337c-4eb8-9533-d0f654ae66a1",
  "vehicleCheckConfirmed": true
}
```

Only a committed transition returns HTTP 200. The server records the
inspection, ends the actual assignment and tracking session, and saves
the trip's completion time at the same instant.

```json
{
  "trip": {
    "id": "f7c4ee02-1012-41fa-98ca-233c9dcc0cda",
    "direction": "PICKUP",
    "status": "COMPLETED",
    "dataVersion": 5,
    "completedAt": "2026-12-16T08:21:54.116Z"
  },
  "reconciliation": {
    "id": "86794a50-6ea4-41cd-98c9-3ffd25256128",
    "evaluatedDataVersion": 4,
    "reconciledCount": 1,
    "vehicleCheckConfirmedAt": "2026-12-16T08:21:54.116Z",
    "vehicleIds": ["d61d8062-a49c-47a8-9123-40d4784994ed"],
    "result": "ELIGIBLE"
  }
}
```

## Recover an uncertain result

Keep the operation pending until the server confirms it. Follow the school's
external procedure if disconnected. When online, read reconciliation again.
For COMPLETED the final driver and school administrator get the saved receipt.
For OPEN, review the latest evidence and inspect again before resubmitting.
[Driver trip detail](bl017-driver-trips-start.md) also shows the final
assignment and the session's end time. An ended session can still appear
in history.

| HTTP | Problem code | Next step |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Check the UUID, positive integer version, literal true confirmation and allowed fields. |
| 401 / 403 | `AUTHENTICATION_ERROR` / `AUTHORIZATION_ERROR` | Sign in or verify school, account, role and assignment with dispatch. |
| 404 | `NOT_FOUND` | Refresh the trip list for the signed-in school. |
| 409 | `TRIP_NOT_OPEN` | Check trip detail. A duplicate close cannot change the original receipt. |
| 409 | `TRIP_VERSION_CONFLICT` | Reload reconciliation. Any intervening attendance write invalidates the reviewed version. |
| 409 | `TRIP_STUDENTS_ON_BOARD` / `TRIP_RECONCILIATION_REQUIRED` | Review the student list and resolve the underlying discrepancy. |
| 409 | `TRIP_COMPLETION_CONTEXT_INVALID` | Check the assignment, tracking and saved decision with dispatch. |
| 409 | `MANIFEST_CONCURRENT_CHANGE` | Reload after a conflicting transaction or a movement at the closing time boundary. |

## Transaction guarantees

The close command takes the same school-scoped trip lock as attendance and
rechecks authority, version, assignment, live session and all movements on
each Serializable attempt. The closing instant must be later than the final
movement because assignment intervals exclude their end.

A successful close writes one `CLOSE_CHECK` at the evaluated version, one
item per matched student, two original event links per item and one
`trip.completed` audit. The trip points to that decision and advances one
version. Existing demo receipts preserve their original version convention.
A failure rolls back the entire transaction. New attendance writes after
completion fail. An authorized exact manual retry can still recover its
original receipt without a second movement.

The backend ends the tracking session. Mobile inspection screens, phone
GPS collection, notification delivery and correction workflows are separate
features.

## Verification

Run from `backend/` with workspace dependencies installed and Docker running
for the integration suite.

```sh
npm test -- src/modules/operations/trips
npm run test:integration -- trip-completion.integration.spec.ts manual-attendance.integration.spec.ts driver-trip-start.integration.spec.ts trip-passenger-manifest.integration.spec.ts demo-bootstrap.integration.spec.ts swagger.integration.spec.ts
```
