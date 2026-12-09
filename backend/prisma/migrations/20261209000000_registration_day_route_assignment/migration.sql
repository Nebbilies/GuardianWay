ALTER TABLE "registration_day"
    ADD COLUMN "assigned_route_id" UUID,
    ADD COLUMN "assigned_planned_stop_id" UUID,
    ADD COLUMN "assignment_version" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "assignment_updated_by_id" UUID,
    ADD COLUMN "assignment_updated_at" TIMESTAMPTZ(3),
    ADD COLUMN "assignment_warning_acceptance_reason" TEXT,
    ADD CONSTRAINT "ck_registration_day_assignment_version" CHECK ("assignment_version" >= 0),
    ADD CONSTRAINT "ck_registration_day_assignment_pair" CHECK (
        ("assigned_route_id" IS NULL) = ("assigned_planned_stop_id" IS NULL)
    ),
    ADD CONSTRAINT "fk_registration_day_assigned_route_id"
        FOREIGN KEY ("school_id", "assigned_route_id") REFERENCES "planned_route" ("school_id", "id")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT "fk_registration_day_assigned_planned_stop_id"
        FOREIGN KEY ("school_id", "assigned_planned_stop_id", "assigned_route_id")
        REFERENCES "planned_stop" ("school_id", "id", "route_id")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT "fk_registration_day_assignment_updated_by_id"
        FOREIGN KEY ("school_id", "assignment_updated_by_id") REFERENCES "user_account" ("school_id", "id")
        ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX "ix_registration_day_assignment"
    ON "registration_day" ("school_id", "assigned_route_id", "service_date", "direction");
