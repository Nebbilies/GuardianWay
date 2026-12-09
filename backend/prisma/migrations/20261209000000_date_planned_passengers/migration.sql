BEGIN;

ALTER TABLE planned_passenger
    ADD COLUMN service_date date,
    ADD COLUMN direction text,
    ADD COLUMN ended_at timestamptz(3),
    DROP CONSTRAINT uq_planned_passenger_plan_version_id_student_id,
    ADD CONSTRAINT ck_planned_passenger_service_context CHECK (
        (service_date IS NULL AND direction IS NULL AND ended_at IS NULL)
        OR (service_date IS NOT NULL AND direction IS NOT NULL
            AND direction IN ('PICKUP', 'DROPOFF') AND source_demand_id IS NOT NULL)
    );

CREATE UNIQUE INDEX ux_legacy_planned_passenger ON planned_passenger (plan_version_id, student_id)
    WHERE service_date IS NULL;
CREATE UNIQUE INDEX ux_current_planned_passenger ON planned_passenger (school_id, student_id, service_date, direction)
    WHERE service_date IS NOT NULL AND ended_at IS NULL;
CREATE INDEX ix_current_planned_passenger_route ON planned_passenger (school_id, route_id, service_date, direction)
    WHERE service_date IS NOT NULL AND ended_at IS NULL;

-- Seeded rosters and upgraded rosters use the same evidence rules.
CREATE FUNCTION backfill_planned_passenger_dates(target_school_id uuid)
RETURNS bigint LANGUAGE sql AS $$
    WITH legacy AS (
        SELECT pp.*, p.direction AS plan_direction, p.effective_from, p.effective_to,
            rs.stop_id, pr.capacity_snapshot
        FROM planned_passenger pp
        JOIN plan_version p ON p.id = pp.plan_version_id AND p.school_id = pp.school_id
        JOIN planned_route pr ON pr.id = pp.route_id AND pr.plan_version_id = p.id AND pr.school_id = pp.school_id
        JOIN planned_stop rs ON rs.id = pp.planned_stop_id AND rs.route_id = pr.id AND rs.school_id = pp.school_id
        WHERE pp.service_date IS NULL AND p.status = 'APPROVED'
            AND (target_school_id IS NULL OR pp.school_id = target_school_id)
    ), evidence AS (
        SELECT l.id AS legacy_id, d.registration_day_id
        FROM legacy l
        JOIN plan_demand d ON d.id = l.source_demand_id AND d.school_id = l.school_id
            AND d.plan_version_id = l.plan_version_id AND d.student_id = l.student_id AND d.stop_id = l.stop_id
        UNION
        SELECT l.id, tp.registration_day_id
        FROM legacy l
        JOIN trip_passenger tp ON tp.planned_passenger_id = l.id AND tp.school_id = l.school_id AND tp.student_id = l.student_id
        JOIN trip t ON t.id = tp.trip_id AND t.school_id = l.school_id AND t.direction = l.plan_direction
        JOIN recurring_schedule sc ON sc.id = t.schedule_id AND sc.school_id = l.school_id AND sc.route_id = l.route_id
        JOIN trip_stop ts ON ts.id = tp.trip_stop_id AND ts.trip_id = t.id AND ts.school_id = l.school_id
            AND ts.planned_stop_id = l.planned_stop_id
        JOIN registration_day rd ON rd.id = tp.registration_day_id AND rd.school_id = l.school_id
            AND rd.service_date = t.service_date AND rd.direction = t.direction
    ), candidates AS (
        SELECT l.school_id, l.plan_version_id, l.route_id, l.student_id, l.planned_stop_id, l.stop_id,
            l.estimated_ride_seconds, l.capacity_snapshot, rd.service_date, rd.direction,
            rd.id AS registration_day_id, rd.approval_stop_snapshot,
            count(*) OVER (PARTITION BY l.school_id, l.student_id, rd.service_date, rd.direction) AS alternatives
        FROM legacy l
        JOIN evidence e ON e.legacy_id = l.id
        JOIN registration_day rd ON rd.id = e.registration_day_id AND rd.school_id = l.school_id
            AND rd.approved_stop_id = l.stop_id AND rd.direction = l.plan_direction
        JOIN service_registration r ON r.id = rd.registration_id AND r.school_id = l.school_id
            AND r.student_id = l.student_id AND r.status = 'APPROVED'
        WHERE rd.service_date >= l.effective_from AND (l.effective_to IS NULL OR rd.service_date <= l.effective_to)
            AND NOT EXISTS (
                SELECT 1 FROM planned_passenger history
                WHERE history.school_id = l.school_id AND history.student_id = l.student_id
                    AND history.service_date = rd.service_date AND history.direction = rd.direction
            )
            AND NOT EXISTS (
                SELECT 1 FROM plan_demand d
                WHERE d.plan_version_id = l.plan_version_id AND d.registration_day_id = rd.id
                    AND (d.student_id <> l.student_id OR d.stop_id <> l.stop_id)
            )
    ), route_loads AS (
        SELECT c.*, count(*) OVER (PARTITION BY school_id, route_id, service_date, direction) AS new_count
        FROM candidates c WHERE alternatives = 1
    ), eligible AS (
        SELECT c.* FROM route_loads c
        WHERE c.new_count + (
            SELECT count(*) FROM planned_passenger pp
            WHERE pp.school_id = c.school_id AND pp.route_id = c.route_id
                AND pp.service_date = c.service_date AND pp.direction = c.direction AND pp.ended_at IS NULL
        ) <= c.capacity_snapshot
    ), new_demands AS (
        INSERT INTO plan_demand (school_id, plan_version_id, registration_day_id, student_id, stop_id, demand_snapshot)
        SELECT school_id, plan_version_id, registration_day_id, student_id, stop_id,
            jsonb_build_object('schemaVersion', 1, 'approvalStopSnapshot', approval_stop_snapshot)
        FROM eligible
        ON CONFLICT (plan_version_id, registration_day_id) DO NOTHING
        RETURNING id, school_id, plan_version_id, registration_day_id
    ), inserted AS (
        INSERT INTO planned_passenger (school_id, plan_version_id, route_id, student_id, planned_stop_id,
            source_demand_id, service_date, direction, estimated_ride_seconds)
        SELECT c.school_id, c.plan_version_id, c.route_id, c.student_id, c.planned_stop_id,
            coalesce(n.id, d.id), c.service_date, c.direction, c.estimated_ride_seconds
        FROM eligible c
        LEFT JOIN new_demands n ON n.school_id = c.school_id AND n.plan_version_id = c.plan_version_id
            AND n.registration_day_id = c.registration_day_id
        LEFT JOIN plan_demand d ON d.school_id = c.school_id AND d.plan_version_id = c.plan_version_id
            AND d.registration_day_id = c.registration_day_id
        RETURNING id
    )
    SELECT count(*) FROM inserted;
$$;

SELECT backfill_planned_passenger_dates(NULL);

COMMIT;
