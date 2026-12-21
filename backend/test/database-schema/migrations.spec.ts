import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { Client } from "pg";

describe("independent migration history", () => {
    let db: Client;
    const qa = path.join(os.tmpdir(), "guardianway-database-foundation-qa");
    beforeAll(async () => {
        db = new Client({ connectionString: inject("schemaDatabaseUrl") });
        await db.connect();
        mkdirSync(qa, { recursive: true });
    });
    afterAll(async () => {
        await db?.end();
    });

    function cli(
        args: string[],
        url = inject("schemaDatabaseUrl"),
        shadow?: string,
    ) {
        return execFileSync(
            process.execPath,
            [
                path.join(
                    path.dirname(
                        createRequire(import.meta.url).resolve(
                            "prisma/package.json",
                        ),
                    ),
                    "build/index.js",
                ),
                ...args,
                "--config",
                "prisma.config.ts",
            ],
            {
                encoding: "utf8",
                env: {
                    ...process.env,
                    SCHEMA_DATABASE_URL: url,
                    DATABASE_URL: url,
                    ...(shadow ? { SCHEMA_SHADOW_DATABASE_URL: shadow } : {}),
                },
            },
        );
    }

    async function catalog(client: Client) {
        return (
            await client.query(`SELECT t.relname AS table_name,c.conname,c.contype,
            pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
            JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
            WHERE n.nspname='public' AND t.relname NOT IN ('_prisma_migrations','spatial_ref_sys')
            ORDER BY t.relname,c.conname`)
        ).rows;
    }

    it("deploys twice without adding migration records or touching attendance", () => {
        const output = cli(["migrate", "deploy"]);
        expect(output).toContain("No pending migrations");
    });

    it("rejects an application database configured as shadow before running Prisma", () => {
        const shadow = new URL(inject("schemaDatabaseUrl"));
        shadow.pathname = "/guardianway";
        expect(() =>
            cli(["validate"], inject("schemaDatabaseUrl"), shadow.toString()),
        ).toThrow();
    });

    it("upgrades a seeded database while preserving passenger history and constraints", async () => {
        await db.query("CREATE DATABASE guardianway_schema_demo");
        const second = new URL(inject("schemaDatabaseUrl"));
        second.pathname = "/guardianway_schema_demo";
        const other = new Client({ connectionString: second.toString() });
        await other.connect();
        try {
            for (const migration of [
                "20261116000000_schema_baseline",
                "20261122000000_scope_operational_references",
            ]) {
                await other.query(
                    readFileSync(
                        path.join(
                            "prisma/migrations",
                            migration,
                            "migration.sql",
                        ),
                        "utf8",
                    ),
                );
            }
            const { seed } = await import("./fixtures/sql-seed.cjs");
            await seed(second.toString(), { legacyPushEndpoints: true });
            const before = await other.query(
                "SELECT id, planned_passenger_id FROM trip_passenger ORDER BY id",
            );
            await other.query(
                readFileSync(
                    "prisma/migrations/20261209000000_date_planned_passengers/migration.sql",
                    "utf8",
                ),
            );
            const rows = await other.query(
                "SELECT service_date::text, direction FROM planned_passenger WHERE service_date IS NOT NULL ORDER BY direction",
            );
            expect(rows.rows).toEqual([
                { service_date: "2026-11-16", direction: "DROPOFF" },
            ]);
            expect(
                (
                    await other.query(
                        "SELECT id, planned_passenger_id FROM trip_passenger ORDER BY id",
                    )
                ).rows,
            ).toEqual(before.rows);
            await expect(
                other.query(`INSERT INTO planned_passenger
                (school_id, route_id, student_id, planned_stop_id, source_demand_id, service_date, direction, estimated_ride_seconds, plan_version_id)
                SELECT school_id, route_id, student_id, planned_stop_id, source_demand_id, service_date, direction,
                    estimated_ride_seconds, plan_version_id FROM planned_passenger WHERE service_date IS NOT NULL`),
            ).rejects.toMatchObject({
                code: "23505",
                constraint: "ux_current_planned_passenger",
            });
            const preparationEvidence =
                await other.query(`SELECT t.id, min(p.created_at) AS passenger_manifest_prepared_at
                FROM trip t LEFT JOIN trip_passenger p ON p.trip_id = t.id AND p.school_id = t.school_id
                GROUP BY t.id ORDER BY t.id`);
            await other.query(
                readFileSync(
                    "prisma/migrations/20261210000000_trip_manifest_preparation/migration.sql",
                    "utf8",
                ),
            );
            expect(
                (
                    await other.query(
                        "SELECT id, passenger_manifest_prepared_at FROM trip ORDER BY id",
                    )
                ).rows,
            ).toEqual(preparationEvidence.rows);
            expect(
                (
                    await other.query(
                        "SELECT id, planned_passenger_id FROM trip_passenger ORDER BY id",
                    )
                ).rows,
            ).toEqual(before.rows);
            const endpoints = await other.query(
                "SELECT id, token_protected, effective_from, effective_to FROM push_endpoint ORDER BY id",
            );
            for (const migration of [
                "20261216000000_push_token_ownership",
                "20261217000000_push_installation_version",
                "20261218000000_push_installation_secret",
                "20261220000000_absence_request_trip_uniqueness",
            ]) {
                await other.query(
                    readFileSync(
                        path.join(
                            "prisma/migrations",
                            migration,
                            "migration.sql",
                        ),
                        "utf8",
                    ),
                );
            }
            expect(
                (
                    await other.query(
                        "SELECT installation_version FROM push_endpoint",
                    )
                ).rows,
            ).toEqual([{ installation_version: 0 }]);
            expect(
                (
                    await other.query(
                        "SELECT installation_secret_hash FROM push_endpoint",
                    )
                ).rows,
            ).toEqual([{ installation_secret_hash: null }]);
            expect(
                (
                    await other.query(
                        "SELECT id, token_protected, effective_from, effective_to FROM push_endpoint ORDER BY id",
                    )
                ).rows,
            ).toEqual(endpoints.rows);
            expect(await catalog(other)).toEqual(await catalog(db));
        } finally {
            await other.end();
        }
    });

    it("has no migration-history drift after replay in an owned shadow database", async () => {
        await db.query("CREATE DATABASE guardianway_schema_shadow");
        const shadow = new URL(inject("schemaDatabaseUrl"));
        shadow.pathname = "/guardianway_schema_shadow";
        const output = cli(
            [
                "migrate",
                "diff",
                "--from-migrations",
                "prisma/migrations",
                "--to-config-datasource",
                "--exit-code",
            ],
            inject("schemaDatabaseUrl"),
            shadow.toString(),
        );
        writeFileSync(path.join(qa, "migration-drift.txt"), output);
        expect(output).toContain("No difference");
    });

    it("proposes no destructive or duplicate SQL from the ORM schema", () => {
        const output = cli([
            "migrate",
            "diff",
            "--from-config-datasource",
            "--to-schema",
            "prisma/schema.prisma",
            "--script",
        ]);
        writeFileSync(path.join(qa, "orm-diff.sql"), output);
        // Keep the actual script as evidence; a CREATE/DROP/ALTER proposal here
        // would make a later schema-driven migration unsafe without review.
        expect(output.trim()).toBe("-- This is an empty migration.");
    });
});
