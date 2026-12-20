# BL-012 Stop-Change Request, Review & Application API

`POST /api/stop-change-requests` lets an authorized parent (`canRequest: true`) submit a `PENDING` stop-change request for a linked student on a prepared `PLANNED` trip without mutating `TripPassenger`, `TripStop`, or `Trip.dataVersion`. Exact retries while `PENDING` return `200` with the existing request even if the trip later starts or passes the configured cutoff (`STOP_CHANGE_CUTOFF_MINUTES`).

Coordinators review requests through `GET /api/stop-change-requests`, `GET /api/stop-change-requests/:id`, `POST /api/stop-change-requests/:id/approve`, and `POST /api/stop-change-requests/:id/reject`:

- **Reject (`POST /:id/reject`)**: declines the `PENDING` request with a required `reviewNote` and leaves the student's current stop, stops list, and trip version unchanged. Allowed even after a trip has started, completed, or been cancelled so stale pending items can be cleared.
- **Approve (`POST /:id/approve`)**: atomically applies the stop change on a `PLANNED` trip via one of three paths:
  1. **Same-trip existing stop**: rebinds `TripPassenger` (`versionNo + 1`, `stopChangeRequestId`) to the matching active `TripStop`.
  2. **Same-trip ad-hoc stop (`newTripStop`)**: inserts a new `TripStop` (`plannedStopId: null`, `changeRequestId`), preserving the `SCHOOL` endpoint position (never after `SCHOOL` on `PICKUP`, never before `SCHOOL` on `DROPOFF`), validating chronological ordering, `checkTripPolicy`, and `requireTripAssignmentAvailability` (`excludeTripId: sourceTrip.id`), and shifting subsequent stops/passengers atomically.
  3. **Cross-trip move (`targetTripId`)**: locks both trips in ascending UUID order, validates same school/date/direction and `requireManifestCapacity`, closes the student's `TripPassenger` on the source trip, and creates a receiving `TripPassenger` (`plannedPassengerId: null`, `stopChangeRequestId`) on the target trip.

## Cancellation Recovery for Cross-Trip Moves

If a coordinator cancels a receiving `PLANNED` trip (`POST /api/bus-trips/:targetTripId/cancel`), the cancelled trip retains its historical manifest, and `manifestRepository.movedOutRegistrationDayIds` immediately stops treating the cancelled trip as an active takeover (`tripIdRef.status !== "CANCELLED"`). The original source trip can then recover the student cleanly via `POST /api/bus-trips/:sourceTripId/passengers/regenerate` (using `preserveAppliedAbsences: true` if other pre-trip overlays exist on the source trip) or via `POST /api/bus-trips/:sourceTripId/start` (which automatically restores rows whose moved-out receiving trip was cancelled while preserving the conflict guard for unrelated assignment changes). Once restored onto an active `PLANNED` trip, the parent can submit a new stop-change request (e.g., to another non-cancelled trip) or a pre-trip absence. If an absence had already been applied to the cancelled receiving trip, operators must arrange a new absence request specifying the source `tripId` (`POST /api/absence-requests` with `tripId`) **before** the source trip starts; starting the source trip first causes the new absence request to enter `PENDING_COORDINATOR` review instead of applying pre-trip.

## Rollout and Rollback

Stop-change approvals are disabled by default (`STOP_CHANGE_APPROVALS_ENABLED=false`).

1. Apply the additive `20261221000000_stop_change_pending_uniqueness` migration before deploying the updated backend.
2. Deploy the BL-012 backend to **every** instance serving trip start, manifest regeneration, trip time updates, trip cancellation, and pre-trip absence traffic with `STOP_CHANGE_APPROVALS_ENABLED=false`. Verify no traffic can reach pre-BL-012 trip handlers.
3. Only after every instance is on BL-012 (or later), set `STOP_CHANGE_APPROVALS_ENABLED=true`. While disabled, `POST /api/stop-change-requests/:id/approve` returns `503`; pending submissions, reads, and rejections remain available.
4. **Rollback floor (both source and receiving trips):** Disabling `STOP_CHANGE_APPROVALS_ENABLED=false` stops new approvals but does not undo committed stop changes. Once any approval has committed, **both** the receiving trip (carrying a `stopChangeRequestId` / `TripStop.changeRequestId` overlay) and any cross-trip source trip (whose closed `EXPECTED` row relies on `movedOutRegistrationDayIds` during regeneration and start) must continue to be served by BL-012 or later handlers. Never route either affected trip back to pre-BL-012 handlers.
