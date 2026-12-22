-- Index global measurementId lookups across TimescaleDB chunks while keeping uniqueness on pk_gps_position (measured_at, id).
CREATE INDEX "ix_gps_position_id" ON "gps_position" ("id");
CREATE INDEX "ix_gps_position_source_message_key" ON "gps_position" ("source_message_key");
