import { describe, expect, it } from "vitest";
import { approvalInput } from "./decision";

describe("stop-change decisions", () => {
    const date = "2026-09-08";
    const zone = "Asia/Ho_Chi_Minh";
    const base = { reviewNote: "Đã kiểm tra", expectedTripDataVersion: 3 };
    const target = "8a938b28-ed20-4d17-bd62-ffdb64c05875";

    it("sends precisely the fields for each approved path", () => {
        expect(approvalInput("existing", base, date, zone)).toEqual(base);
        expect(
            approvalInput("transfer", base, date, zone, target, "", 4),
        ).toEqual({
            ...base,
            targetTripId: target,
            expectedTargetTripDataVersion: 4,
        });
        expect(approvalInput("insert", base, date, zone, "2", "07:05")).toEqual(
            {
                ...base,
                newTripStop: {
                    sequenceNo: 2,
                    plannedAt: "2026-09-08T00:05:00.000Z",
                },
            },
        );
    });

    it("requires a destination or valid insertion details", () => {
        expect(() => approvalInput("transfer", base, date, zone)).toThrow();
        expect(() =>
            approvalInput("transfer", base, date, zone, target),
        ).toThrow();
        expect(() =>
            approvalInput("insert", base, date, zone, "2", ""),
        ).toThrow();
    });
});
