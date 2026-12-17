"use strict";

const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { targetUrl } = require("../../../prisma/target-guard.cjs");
const records = require("./sql-seed-data.json");

async function seed(connectionString, { legacyPushEndpoints = false } = {}) {
    const prisma = new PrismaClient({
        adapter: new PrismaPg({
            connectionString: targetUrl(connectionString),
        }),
    });
    try {
        await prisma.$transaction(
            async (tx) => {
                const newTrips = new Set();
                for (const record of records) {
                    const data = { ...record.data };
                    for (const key of record.dates) {
                        data[key] = new Date(data[key]);
                    }
                    // Seed owns these fixed UUIDs. Never upsert updates over history.
                    if (
                        !(await tx[record.model].findUnique({
                            where: record.where,
                            select: { id: true },
                        }))
                    ) {
                        if (
                            legacyPushEndpoints &&
                            record.model === "pushEndpoint"
                        ) {
                            // Seed the pre-version schema without current ORM defaults.
                            await tx.$executeRaw`
                                INSERT INTO push_endpoint
                                (id, school_id, account_id, device_key, provider, token_protected, effective_from, created_at, updated_at)
                                VALUES (${data.id}::uuid, ${data.schoolId}::uuid, ${data.accountId}::uuid,
                                    ${data.deviceKey}, ${data.provider}, ${data.tokenProtected},
                                    ${data.effectiveFrom}, ${data.createdAt}, ${data.updatedAt})
                            `;
                        } else {
                            await tx[record.model].create({
                                data,
                                select: { id: true },
                            });
                        }
                        if (record.model === "trip") {
                            newTrips.add(data.id);
                        }
                    }
                }
                for (const record of records.filter(
                    (row) => row.model === "tripReconciliation",
                )) {
                    if (newTrips.has(record.data.tripId)) {
                        await tx.trip.update({
                            where: { id: record.data.tripId },
                            data: {
                                status: "COMPLETED",
                                completedAt: new Date(record.data.evaluatedAt),
                                closedReconciliationId: record.data.id,
                            },
                            select: { id: true },
                        });
                    }
                }
            },
            { timeout: 30_000 },
        );
    } finally {
        await prisma.$disconnect();
    }
}

module.exports = { seed };
