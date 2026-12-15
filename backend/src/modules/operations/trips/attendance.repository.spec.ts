import { Prisma } from "@prisma/client";
import { expect, it } from "vitest";
import { isAttendanceKeyCollision } from "./attendance.repository";

it("only treats the attendance key constraint as a recoverable insert collision", () => {
    const fields = ["school_id", "operation_key"];
    const error = (meta: Record<string, unknown>, code = "P2002") =>
        new Prisma.PrismaClientKnownRequestError("collision", {
            code,
            clientVersion: "7",
            meta,
        });
    expect(isAttendanceKeyCollision(error({ target: fields }))).toBe(true);
    expect(
        isAttendanceKeyCollision(
            error({ target: "uq_attendance_event_school_id_operation_key" }),
        ),
    ).toBe(true);
    expect(
        isAttendanceKeyCollision(
            error({
                driverAdapterError: { cause: { constraint: { fields } } },
            }),
        ),
    ).toBe(true);
    for (const unrelated of [
        new Error("P2002"),
        error({ target: fields }, "P2003"),
        error({ target: ["id"] }),
        error({ target: [...fields, "id"] }),
        error({}),
    ]) {
        expect(isAttendanceKeyCollision(unrelated)).toBe(false);
    }
});
