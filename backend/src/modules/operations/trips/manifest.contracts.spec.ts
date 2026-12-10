import { expect, it } from "vitest";
import { manifestRegenerationBody } from "./manifest.contracts";

it("accepts only a current version and bounded reason, with no context overrides", () => {
    expect(
        manifestRegenerationBody.parse({
            expectedDataVersion: 1,
            reason: "  Updated planning  ",
        }),
    ).toEqual({ expectedDataVersion: 1, reason: "Updated planning" });
    for (const body of [
        {},
        { expectedDataVersion: 0 },
        { expectedDataVersion: 1.5 },
        { expectedDataVersion: 1, reason: "x".repeat(1001) },
        ...[
            "schoolId",
            "routeId",
            "serviceDate",
            "direction",
            "passengers",
            "status",
        ].map((key) => ({ expectedDataVersion: 1, [key]: "override" })),
    ]) {
        expect(manifestRegenerationBody.safeParse(body).success).toBe(false);
    }
});
