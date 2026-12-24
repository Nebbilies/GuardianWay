import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { trackingApi } from "./contracts";
import TrackingScreen from "./tracking-screen";

vi.mock("next/dynamic", () => ({
    default:
        () =>
        ({ rows, interrupted }: { rows: unknown[]; interrupted: boolean }) => (
            <div data-testid="tracking-map">
                {rows.length}/{String(interrupted)}
            </div>
        ),
}));

const timezone = "Asia/Ho_Chi_Minh";
const tripId = "00000000-0000-4000-8000-000000000001";
const gpsTime = "2026-12-24T14:00:00.000Z";
const row = {
    trip: {
        id: tripId,
        direction: "PICKUP",
        serviceDate: "2026-12-24",
        status: "OPEN",
    },
    vehicle: { id: tripId, code: "BUS001", plateNumber: "51B-000.01" },
    latestPosition: {
        latitude: 10.77,
        longitude: 106.7,
        vehicleId: tripId,
        vehicleCode: "BUS001",
        measuredAt: gpsTime,
        receivedAt: gpsTime,
    },
    freshness: { status: "FRESH" },
} as const;
const page = {
    data: [row],
    metadata: {
        currentPage: 1,
        pageCount: 1,
        totalCount: 1,
        isFirstPage: true,
        isLastPage: true,
        previousPage: null,
        nextPage: null,
        schoolTimezone: timezone,
    },
};
const detail = { ...row, schoolTimezone: timezone };

afterEach(() => {
    cleanup();
    window.dispatchEvent(new Event("online"));
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it("keeps cached GPS unconfirmed until each resource refreshes after going offline", async () => {
    vi.useFakeTimers();
    const nextPage = Promise.withResolvers<typeof page>();
    const nextDetail = Promise.withResolvers<typeof detail>();
    const list = vi
        .spyOn(trackingApi, "list")
        .mockResolvedValueOnce(page)
        .mockReturnValue(nextPage.promise);
    const readDetail = vi
        .spyOn(trackingApi, "detail")
        .mockResolvedValueOnce(detail)
        .mockReturnValue(nextDetail.promise);
    render(<TrackingScreen />);
    await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
    });
    fireEvent.click(screen.getByRole("button", { name: /BUS001/ }));
    await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
    });
    expect(screen.getByText("Xe ghi lúc")).toBeInTheDocument();
    expect(screen.getAllByText("Vị trí mới")).toHaveLength(2);

    act(() => {
        window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getAllByText("Chưa xác nhận độ mới")).toHaveLength(2);
    expect(screen.getByTestId("tracking-map")).toHaveTextContent("1/true");
    await act(async () => {
        await vi.advanceTimersByTimeAsync(130_000);
    });
    expect(list).toHaveBeenCalledTimes(1);
    expect(readDetail).toHaveBeenCalledTimes(1);

    await act(async () => {
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(20);
    });
    expect(screen.getAllByText("Chưa xác nhận độ mới")).toHaveLength(2);
    expect(list).toHaveBeenCalledTimes(2);
    expect(readDetail).toHaveBeenCalledTimes(2);
    await act(async () => {
        nextPage.resolve(page);
    });
    expect(screen.getByTestId("tracking-map")).toHaveTextContent("1/false");
    expect(screen.getAllByText("Chưa xác nhận độ mới")).toHaveLength(1);
    await act(async () => {
        nextDetail.resolve(detail);
    });
    expect(screen.getAllByText("Vị trí mới")).toHaveLength(2);
});

it("hides cached trips and markers when the detail reports an expired session", async () => {
    vi.spyOn(trackingApi, "list").mockResolvedValue(page);
    vi.spyOn(trackingApi, "detail").mockRejectedValue(
        new ApiError("AUTHENTICATION_ERROR", 401),
    );
    render(<TrackingScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /BUS001/ }));

    expect(
        await screen.findByText(
            "Phiên đã hết hạn hoặc bạn không có quyền xem chuyến.",
            {},
            { timeout: 300 },
        ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /BUS001/ })).toBeNull();
    expect(screen.getByTestId("tracking-map")).toHaveTextContent("0/");
});

it.each([403, 404])(
    "keeps the list available for a trip-scoped %s",
    async (status) => {
        vi.spyOn(trackingApi, "list").mockResolvedValue(page);
        vi.spyOn(trackingApi, "detail").mockRejectedValue(
            new ApiError("UNKNOWN_ERROR", status),
        );
        render(<TrackingScreen />);
        fireEvent.click(await screen.findByRole("button", { name: /BUS001/ }));

        expect(
            await screen.findByText("Chuyến này hiện không xem được."),
        ).toBeInTheDocument();
        expect(
            screen.getByRole("button", { name: /BUS001/ }),
        ).toBeInTheDocument();
        expect(screen.getByTestId("tracking-map")).toHaveTextContent("1/false");
    },
);
