ALTER TABLE trip ADD COLUMN passenger_manifest_prepared_at timestamptz(3);

-- Only saved passenger evidence establishes that a historical manifest existed.
UPDATE trip t
SET passenger_manifest_prepared_at = evidence.prepared_at
FROM (
    SELECT school_id, trip_id, min(created_at) AS prepared_at
    FROM trip_passenger
    GROUP BY school_id, trip_id
) evidence
WHERE t.school_id = evidence.school_id AND t.id = evidence.trip_id;
