ALTER TABLE "push_endpoint" ADD COLUMN "installation_version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "push_endpoint" ADD CONSTRAINT "ck_push_installation_version" CHECK (installation_version >= 0);
CREATE INDEX "ix_push_endpoint_installation_version" ON "push_endpoint" (device_key, installation_version DESC);
