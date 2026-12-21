# BL-012 Stop-Change Request, Review & Application API

`POST /api/stop-change-requests` lets an authorized parent (`canRequest: true`) submit a `PENDING` stop-change request for a linked student on a prepared `PLANNED` trip without mutating `TripPassenger`, `TripStop`, or `Trip.dataVersion`. Exact retries while `PENDING` return `200` with the existing request even if the trip later starts or passes the configured cutoff (`STOP_CHANGE_CUTOFF_MINUTES`).

Coordinators review requests through `GET /api/stop-change-requests`, `GET /api/stop-change-requests/:id`, `POST /api/stop-change-requests/:id/approve`, and `POST /api/stop-change-requests/:id/reject`:

- **Reject (`POST /:id/reject`)**: declines the `PENDING` request with a required `reviewNote` and leaves the student's current stop, stops list, and trip version unchanged. Allowed even after a trip has started, completed, or been cancelled so stale pending items can be cleared.
- **Approve (`POST /:id/approve`)**: atomically applies the stop change on a `PLANNED` trip via one of three paths:
  1. **Same-trip existing stop**: rebinds `TripPassenger` (`versionNo + 1`, `stopChangeRequestId`) to the matching active `TripStop`.
  2. **Same-trip ad-hoc stop (`newTripStop`)**: inserts a new `TripStop` (`plannedStopId: null`, `changeRequestId`), preserving the `SCHOOL` endpoint position (never after `SCHOOL` on `PICKUP`, never before `SCHOOL` on `DROPOFF`), validating chronological ordering, `checkTripPolicy`, and `requireTripAssignmentAvailability` (`excludeTripId: sourceTrip.id`), and shifting subsequent stops/passengers atomically.
  3. **Cross-trip move (`targetTripId`)**: locks both trips in ascending UUID order, validates same school/date/direction and `requireManifestCapacity`, closes the student's `TripPassenger` on the source trip, and creates a receiving `TripPassenger` (`plannedPassengerId: null`, `stopChangeRequestId`) on the target trip.

## Cancellation Recovery for Cross-Trip Moves

Cancellation of a receiving trip with an active cross-trip move restores the student within the same transaction. The latest eligible former trip gets priority. It must be prepared and unstarted, serve a compatible stop, and have room for the returning student. If any student cannot be restored, cancellation returns `409 STOP_CHANGE_RECOVERY_UNAVAILABLE` and dispatch must arrange service before trying again. The cancelled trip retains its roster as of cancellation, including the original stop change and any absence applied there. To report an absence on the restored trip, send a new request with that trip's ID before it starts.

Manifest preparation still recovers older records for which cancellation did not restore the roster. Former trips defer to a live trip holding the registration day. A newly prepared replacement receives its normally assigned passengers if the day has no active holder. Without a live holder, former trips restore the most recent eligible assignment.

If `STOP_CHANGE_CUTOFF_MINUTES` is unset, the trip-start restriction applies without an additional lead time. If configured, it must be a positive integer. Invalid settings return `503` for new decisions that require the cutoff.

## Rollout and Rollback

Stop-change approvals are disabled by default (`STOP_CHANGE_APPROVALS_ENABLED=false`).

1. Apply the additive `20261221000000_stop_change_pending_uniqueness` migration before deploying the updated backend.
2. Deploy BL-012 push notification workers (with `NOTIFICATION_TOKEN_KEY` configured) **before** or alongside deploying BL-012 API instances serving `/api/stop-change-requests`. Because pending submissions are live while `STOP_CHANGE_APPROVALS_ENABLED=false` and write `origin_stop_change_request_id` outbox notifications with a 24-hour push delivery window, pre-BL-012 workers will not claim stop-change push jobs; keep at least one BL-012 push-enabled worker running within 24 hours of any pending stop-change submission so coordinators do not miss push alerts (authenticated inbox records remain durable regardless of push delivery).
3. Deploy the BL-012 backend to **every** instance serving trip start, manifest regeneration, trip time updates, trip cancellation, and pre-trip absence traffic with `STOP_CHANGE_APPROVALS_ENABLED=false`. Verify no traffic can reach pre-BL-012 trip handlers.
4. Only after every instance is on BL-012 (or later), set `STOP_CHANGE_APPROVALS_ENABLED=true`. While disabled, `POST /api/stop-change-requests/:id/approve` returns `503`; pending submissions, reads, and rejections remain available.
5. **Rollback floor (both source and receiving trips, plus push workers):** Disabling `STOP_CHANGE_APPROVALS_ENABLED=false` stops new approvals but does not undo committed stop changes. Once any approval has committed, **both** the receiving trip (carrying a `stopChangeRequestId` / `TripStop.changeRequestId` overlay) and any cross-trip source trip (whose closed `EXPECTED` row relies on `movedOutRegistrationDayIds` during regeneration and start) must continue to be served by BL-012 or later handlers. Never route either affected trip back to pre-BL-012 handlers. Likewise, if pending stop-change submissions were accepted during a rollout, keep a BL-012 push worker active until those notifications are delivered or past the 24-hour window.
