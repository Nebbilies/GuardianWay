-- Preserve single request identity per (school, trip, registration_day) across mixed versions and retries.
CREATE UNIQUE INDEX "ux_absence_request_school_trip_day"
ON "absence_request" (school_id, trip_id, registration_day_id)
WHERE trip_id IS NOT NULL;
