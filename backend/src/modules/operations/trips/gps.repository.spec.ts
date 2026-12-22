import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { isGpsKeyCollision } from "./gps.repository";

function p2002(meta: Record<string, unknown>) {
    return new Prisma.PrismaClientKnownRequestError(
        "Unique constraint failed",
        {
            code: "P2002",
            clientVersion: "test",
            meta,
        },
    );
}

describe("isGpsKeyCollision", () => {
    it("recognizes composite pk_gps_position and TimescaleDB chunk PK collisions", () => {
        expect(
            isGpsKeyCollision(p2002({ target: ["measured_at", "id"] })),
        ).toBe(true);
        expect(isGpsKeyCollision(p2002({ target: ["measuredAt", "id"] }))).toBe(
            true,
        );
        expect(isGpsKeyCollision(p2002({ target: "pk_gps_position" }))).toBe(
            true,
        );
        expect(
            isGpsKeyCollision(
                p2002({
                    driverAdapterError: {
                        cause: {
                            constraint: {
                                index: "_hyper_1_4_chunk_pk_gps_position",
                            },
                        },
                    },
                }),
            ),
        ).toBe(true);
    });

    it("ignores unrelated errors and constraints", () => {
        expect(isGpsKeyCollision(new Error("boom"))).toBe(false);
        expect(
            isGpsKeyCollision(p2002({ target: "ux_open_tracking_session" })),
        ).toBe(false);
    });
});
