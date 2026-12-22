import {
    cleanup,
    fireEvent,
    render,
    screen,
    within,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lateAbsenceApi, type LateAbsence } from "./contracts";
import { LateAbsenceDetail } from "./detail";

const date = "2026-09-08";
const startedAt = date + "T07:00:00.000Z";
const processedAt = date + "T07:20:00.000Z";
const reason = "Học sinh có lịch khám";
const note = "Đã trao đổi với tài xế";
const context: NonNullable<LateAbsence["context"]> = {
    student: { id: "student", code: "HS01", fullName: "Hà Lê" },
    trip: {
        id: "trip",
        status: "OPEN",
        direction: "PICKUP",
        serviceDate: date,
        plannedStartAt: startedAt,
        startedAt,
        completedAt: null,
        cancelledAt: null,
        dataVersion: 2,
    },
    passenger: null,
    attendance: {
        status: "NOT_BOARDED",
        movements: [],
        hasOtherTripAttendance: false,
        otherTripIds: [],
    },
    hasResolution: false,
    canApprove: true,
    requiredServiceMilestone: "BEFORE_PICKUP_STOP",
    blockingReason: null,
};
const pending: LateAbsence = {
    id: "request",
    tripId: "trip",
    studentId: "student",
    serviceDate: date,
    direction: "PICKUP",
    status: "PENDING_COORDINATOR",
    reason,
    submittedAt: startedAt,
    appliedAt: null,
    processedAt: null,
    resolutionNote: null,
    relatedTrip: null,
    context,
};

function show(refreshed: LateAbsence) {
    vi.spyOn(lateAbsenceApi, "get")
        .mockResolvedValueOnce(pending)
        .mockResolvedValue(refreshed);
    render(
        <SWRConfig
            value={{ provider: () => new Map(), shouldRetryOnError: false }}
        >
            <LateAbsenceDetail id={pending.id} />
        </SWRConfig>,
    );
}

async function open(action: string) {
    fireEvent.click(
        await screen.findByRole("button", { name: action }),
    );
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox", { name: /căn cứ xử lý/i }), {
        target: { value: note },
    });
    return dialog;
}

beforeEach(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("shows the parent's reason separately from the coordinator note", async () => {
    show(pending);
    expect(await screen.findByText(reason)).toBeVisible();
    expect(screen.getByText("Lý do phụ huynh gửi")).toBeVisible();
});

it("requires fresh confirmation after loading a different trip version", async () => {
    const approve = vi
        .spyOn(lateAbsenceApi, "approve")
        .mockRejectedValueOnce(new Error("Conflict"))
        .mockResolvedValue({ ...pending, status: "APPLIED", processedAt });
    show({
        ...pending,
        context: { ...context, trip: { ...context.trip!, dataVersion: 3 } },
    });
    const dialog = await open("Duyệt");
    const confirmation = dialog.getByRole("checkbox");
    fireEvent.click(confirmation);
    fireEvent.click(dialog.getByRole("button", { name: "Xác nhận duyệt" }));
    expect(approve).toHaveBeenCalledWith(
        pending.id,
        expect.objectContaining({
            expectedTripDataVersion: 2,
        }),
    );
    expect(await dialog.findByText(/dữ liệu xử lý đã thay đổi/i)).toBeVisible();
    expect(confirmation).not.toBeChecked();
    expect(
        dialog.getByRole("button", { name: "Xác nhận duyệt" }),
    ).toBeDisabled();
    expect(dialog.getByRole("textbox")).toHaveValue(note);
    fireEvent.click(dialog.getByRole("button", { name: "Hủy" }));
    const reopened = await open("Duyệt");
    fireEvent.click(reopened.getByRole("checkbox"));
    fireEvent.click(reopened.getByRole("button", { name: "Xác nhận duyệt" }));
    expect(approve).toHaveBeenLastCalledWith(
        pending.id,
        expect.objectContaining({
            expectedTripDataVersion: 3,
        }),
    );
    expect(await screen.findByText("Đã áp dụng")).toBeVisible();
});

it("shows a new approval blocker in the open dialog", async () => {
    vi.spyOn(lateAbsenceApi, "approve").mockRejectedValue(
        new Error("Conflict"),
    );
    show({
        ...pending,
        context: {
            ...context,
            canApprove: false,
            requiredServiceMilestone: null,
            blockingReason: "ABSENCE_STUDENT_HAS_ATTENDANCE",
        },
    });
    const dialog = await open("Duyệt");
    fireEvent.click(dialog.getByRole("checkbox"));
    fireEvent.click(dialog.getByRole("button", { name: "Xác nhận duyệt" }));
    expect(
        await dialog.findByText("Đã có điểm danh thực tế cho học sinh này."),
    ).toBeVisible();
    expect(
        dialog.getByRole("button", { name: "Xác nhận duyệt" }),
    ).toBeDisabled();
});

it("blocks resending an earlier clarification note after a lost response", async () => {
    const clarify = vi
        .spyOn(lateAbsenceApi, "clarify")
        .mockRejectedValue(new Error("Response lost"));
    show({
        ...pending,
        status: "NEEDS_CLARIFICATION",
        processedAt,
        resolutionNote: note,
    });
    const dialog = await open("Cần làm rõ");
    const submit = dialog.getByRole("button", { name: "Cần làm rõ" });
    fireEvent.click(submit);
    expect(clarify).toHaveBeenCalledWith(pending.id, {
        resolutionNote: note,
        expectedProcessedAt: null,
    });
    expect(await dialog.findByText(/dữ liệu xử lý đã thay đổi/i)).toBeVisible();
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest("form")!);
    expect(clarify).toHaveBeenCalledTimes(1);
});
