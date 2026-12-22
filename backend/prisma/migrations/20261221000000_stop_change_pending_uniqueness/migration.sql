-- Enforce at most one active PENDING stop-change request per school and registration day
-- under concurrent parent submissions while permitting a new request after REJECTED/APPROVED.
CREATE UNIQUE INDEX IF NOT EXISTS "ux_stop_change_request_pending"
    ON "stop_change_request" ("school_id", "registration_day_id")
    WHERE "status" = 'PENDING';
