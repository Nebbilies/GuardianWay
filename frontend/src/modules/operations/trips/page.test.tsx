import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
    within,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
    fixtureClient,
    trips,
} from "../../../../../fixtures/transport/fixture";
import type { TripDetail } from "./contracts";
import type { manifestApi } from "./manifest-contracts";
import { TripsPage } from "./page";

type Manifest = Awaited<ReturnType<typeof manifestApi.get>>;
const instant = "2026-11-23T00:00:00Z";
const uid = (n: number) =>
    "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const school = {
    id: uid(1),
    code: "TEST",
    name: "Trường thử nghiệm",
    timezone: "Asia/Ho_Chi_Minh",
};

async function manifestFixture(scenario: keyof typeof trips) {
    const { trip, passengers } = await fixtureClient("admin").passengers(
        trips[scenario],
    );
    const manifest: Manifest = {
        trip: {
            ...trip,
            dataVersion: 1,
            passengerManifestPrepared: true,
            passengerManifestPreparedAt: instant,
        },
        passengers: passengers.map((passenger, index) => ({
            ...passenger,
            registrationDayId: uid(10 + index),
            plannedPassengerId: null,
            tripStopId: uid(20),
            versionNo: 1,
            disposition: "EXPECTED",
            sequenceNo: 1,
            plannedAt: instant,
        })),
    };
    return manifest;
}

function tripDetail({ trip }: Manifest): TripDetail {
    const stop: TripDetail["stops"][number] = {
        id: uid(20),
        logicalStopKey: uid(21),
        previousStopId: null,
        stopId: uid(22),
        versionNo: trip.dataVersion,
        sequenceNo: 1,
        plannedAt:
            trip.dataVersion === 1
                ? "2026-11-22T23:30:00Z"
                : "2026-11-23T00:30:00Z",
        stopSnapshot: {
            code: "BEN",
            name: "Điểm đón Bến An",
            address: "12 đường Bến An",
            latitude: 10,
            longitude: 106,
            kind: "SERVICE_POINT",
        },
        effectiveFrom: instant,
        effectiveTo: null,
    };
    return {
        ...trip,
        schoolId: school.id,
        scheduleId: uid(2),
        scheduleKey: uid(3),
        plannedStartAt: instant,
        initialVehicleId: null,
        initialDriverId: null,
        vehicleLabel: "XE01 \u00b7 51B-123.45",
        driverLabel: null,
        operatingPolicyId: null,
        cancelledAt: null,
        createdAt: instant,
        updatedAt: instant,
        stops: [stop],
        stopHistory: [stop],
    };
}

function renderTrips(
    manifests: Manifest[],
    getManifest = (manifest: Manifest): Response | Promise<Response> =>
        Response.json(manifest),
    updateTrip?: (manifest: Manifest, request: RequestInit) => void,
    getSchool = (): Response | Promise<Response> => Response.json(school),
) {
    vi.stubGlobal("fetch", async (input: string, request: RequestInit) => {
        const path = new URL(input).pathname;
        if (path === "/api/school-context") return getSchool();
        if (path === "/api/bus-trips") {
            return Response.json({
                data: manifests.map(tripDetail),
                metadata: {
                    currentPage: 1,
                    isFirstPage: true,
                    isLastPage: true,
                    previousPage: null,
                    nextPage: null,
                    pageCount: 1,
                    totalCount: manifests.length,
                },
            });
        }
        const manifest = manifests.find(
            ({ trip }) => trip.id === path.split("/")[3],
        );
        if (!manifest) throw new Error(`Unexpected request ${path}`);
        if (path.endsWith("/passengers")) return getManifest(manifest);
        if (request.method === "PATCH" || path.endsWith("/cancel")) {
            if (!updateTrip) throw new Error(`Unexpected write ${path}`);
            updateTrip(manifest, request);
        }
        return Response.json(tripDetail(manifest));
    });
    render(
        <SWRConfig
            value={{ provider: () => new Map(), shouldRetryOnError: false }}
        >
            <TripsPage />
        </SWRConfig>,
    );
}

async function openTrip({ trip }: Manifest) {
    const direction = trip.direction === "PICKUP" ? "Đón" : "Trả";
    const row = await screen.findByRole("row", {
        name: new RegExp(`${trip.serviceDate} / ${direction}`),
    });
    fireEvent.click(within(row).getByRole("button", { name: "Chi tiết" }));
    return screen.findByRole("dialog", { name: "Chi tiết chuyến" });
}

const listName = "Danh sách học sinh dự kiến";
const emptyMessage = "Không có học sinh dự kiến cho chuyến này.";
const unpreparedMessage = "Chuyến này chưa được chuẩn bị danh sách dự kiến.";

beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

it("labels only passenger exceptions and keeps two visits to the same stop separate", async () => {
    const manifest = await manifestFixture("planned");
    const [an, binh, chi] = manifest.passengers;
    manifest.passengers = [
        {
            ...binh,
            tripStopId: uid(21),
            sequenceNo: 2,
            disposition: "ABSENT_APPROVED",
        },
        an,
        { ...chi, disposition: "FUTURE_STATUS" },
    ];
    renderTrips([manifest]);
    const dialog = await openTrip(manifest);
    const list = await within(dialog).findByRole("region", {
        name: listName,
    });
    await within(list).findByText("An Nguyễn");
    expect(
        within(list)
            .getAllByRole("heading", { level: 4 })
            .map((heading) => heading.textContent),
    ).toEqual(["1. Điểm đón Bến An", "2. Điểm đón Bến An"]);
    const [firstVisit, secondVisit] = within(list).getAllByRole("list");
    const [expected, unknown] = within(firstVisit).getAllByRole("listitem");
    expect(expected).toHaveTextContent(/^An Nguyễn$/);
    expect(within(unknown).getByText("Chưa rõ trạng thái")).toBeInTheDocument();
    expect(within(secondVisit).getByText("Nghỉ")).toBeInTheDocument();
});

it("filters the current trip by student name or code and restores all rows when cleared", async () => {
    const manifest = await manifestFixture("planned");
    renderTrips([manifest]);
    const dialog = await openTrip(manifest);
    const search = await within(dialog).findByRole("searchbox", {
        name: "Tìm theo tên hoặc mã học sinh",
    });
    const results = within(dialog).getByRole("region", {
        name: "Kết quả danh sách học sinh",
    });
    expect(within(results).getByText("An Nguyễn")).toBeInTheDocument();
    expect(within(results).getByText("Bình Nguyễn")).toBeInTheDocument();
    expect(within(dialog).getByText("06:30:00")).toBeInTheDocument();
    expect(within(dialog).getByText("23/11/26")).toBeInTheDocument();
    expect(within(dialog).queryByText(/phiên bản/i)).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "binh nguyen" } });
    expect(within(results).getByText("Bình Nguyễn")).toBeInTheDocument();
    expect(within(results).queryByText("An Nguyễn")).not.toBeInTheDocument();
    fireEvent.change(search, {
        target: { value: manifest.passengers[0].student.code.toLowerCase() },
    });
    expect(within(results).getByText("An Nguyễn")).toBeInTheDocument();
    expect(within(results).queryByText("Bình Nguyễn")).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: "không tồn tại" } });
    expect(
        within(results).getByText("Không tìm thấy học sinh phù hợp."),
    ).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "" } });
    expect(within(results).getByText("An Nguyễn")).toBeInTheDocument();
    expect(within(results).getByText("Bình Nguyễn")).toBeInTheDocument();
});

it("keeps trip and passenger details visible until the school-local stop time is available", async () => {
    const manifest = await manifestFixture("planned");
    const context = Promise.withResolvers<Response>();
    renderTrips([manifest], undefined, undefined, () => context.promise);
    const details = within(await openTrip(manifest));

    expect(await details.findByText("An Nguyễn")).toBeInTheDocument();
    expect(details.getByText("12 đường Bến An")).toBeInTheDocument();
    expect(details.queryByText("23:30:00")).not.toBeInTheDocument();
    expect(details.queryByText("22/11/26")).not.toBeInTheDocument();
    expect(details.getByText("Đang tải giờ ghé…")).toBeInTheDocument();

    await act(async () => context.resolve(Response.json(school)));
    expect(await details.findByText("06:30:00")).toBeInTheDocument();
    expect(details.getByText("23/11/26")).toBeInTheDocument();
});

it("shows that the stop time is unavailable when school context fails", async () => {
    const manifest = await manifestFixture("planned");
    renderTrips([manifest], undefined, undefined, () =>
        Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 }),
    );
    const details = within(await openTrip(manifest));

    expect(await details.findByText("An Nguyễn")).toBeInTheDocument();
    expect(details.queryByText("23:30:00")).not.toBeInTheDocument();
    expect(details.getByText("Chưa tải được giờ ghé")).toBeInTheDocument();
});

it.each([
    { scenario: "empty", prepared: true, message: emptyMessage },
    { scenario: "empty", prepared: false, message: unpreparedMessage },
    {
        scenario: "planned",
        prepared: false,
        message: unpreparedMessage,
        passenger: "An Nguyễn",
    },
] as const)(
    "shows the exact status for a $scenario manifest with prepared=$prepared",
    async ({ scenario, prepared, message, ...expected }) => {
        const manifest = await manifestFixture(scenario);
        manifest.trip.passengerManifestPrepared = prepared;
        manifest.trip.passengerManifestPreparedAt = prepared ? instant : null;
        renderTrips([manifest]);
        const dialog = await openTrip(manifest);
        const list = await within(dialog).findByRole("region", {
            name: listName,
        });
        expect(await within(list).findByText(message)).toBeInTheDocument();
        if (expected.passenger)
            expect(
                within(list).getByText(expected.passenger),
            ).toBeInTheDocument();
        else
            expect(
                within(list).queryByRole("listitem"),
            ).not.toBeInTheDocument();
    },
);

it("keeps trip details visible while an unavailable manifest is retried", async () => {
    const manifest = await manifestFixture("planned");
    const pending = Promise.withResolvers<Response>();
    let response: Response | Promise<Response> = pending.promise;
    renderTrips([manifest], () => response);
    const dialog = await openTrip(manifest);
    const list = await within(dialog).findByRole("region", { name: listName });
    expect(
        within(list).getByText("Đang tải danh sách dự kiến…"),
    ).toBeInTheDocument();
    await act(async () => {
        pending.resolve(
            Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 }),
        );
    });
    expect(await within(list).findByRole("alert")).toBeInTheDocument();
    expect(within(dialog).getByText("Xe dự kiến")).toBeInTheDocument();
    expect(within(dialog).getByText("XE01 (51B-123.45)")).toBeInTheDocument();
    expect(within(dialog).getByText("Tài xế dự kiến")).toBeInTheDocument();
    expect(within(dialog).getByText("Chưa phân công")).toBeInTheDocument();
    response = Response.json(manifest);
    fireEvent.click(within(list).getByRole("button", { name: "Thử lại" }));
    expect(await within(list).findByText("An Nguyễn")).toBeInTheDocument();
    expect(within(list).queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps a late pickup response out of the dropoff trip's dialog", async () => {
    const pickup = await manifestFixture("planned");
    const dropoff = await manifestFixture("empty");
    const latePickup = Promise.withResolvers<Response>();
    renderTrips([pickup, dropoff], (manifest) =>
        manifest.trip.id === pickup.trip.id
            ? latePickup.promise
            : Response.json(dropoff),
    );
    const first = await openTrip(pickup);
    expect(
        await within(first).findByText("Đang tải danh sách dự kiến…"),
    ).toBeInTheDocument();
    fireEvent.click(within(first).getByRole("button", { name: "Đóng" }));
    const second = await openTrip(dropoff);
    await within(second).findByText(emptyMessage);
    await act(async () => latePickup.resolve(Response.json(pickup)));
    expect(within(second).getByText(emptyMessage)).toBeInTheDocument();
    expect(within(second).queryByText("An Nguyễn")).not.toBeInTheDocument();
});

it.each([
    { action: "Sửa", title: "Sửa chuẩn bị chuyến", submit: "Lưu chuẩn bị" },
    { action: "Hủy", title: "Hủy chuyến", submit: "Xác nhận hủy" },
])(
    "loads a fresh saved manifest after the $action action",
    async ({ action, title, submit }) => {
        const manifest = await manifestFixture("planned");
        const refreshed = Promise.withResolvers<Response>();
        renderTrips(
            [manifest],
            (current) =>
                current.trip.dataVersion === 1
                    ? Response.json(current)
                    : refreshed.promise,
            (current, request) => {
                current.trip.dataVersion = 2;
                if (action === "Hủy") {
                    current.trip.status = "CANCELLED";
                    current.trip.cancellationReason = JSON.parse(
                        String(request.body),
                    ).reason;
                }
            },
        );
        const before = await openTrip(manifest);
        expect(
            await within(before).findByText("An Nguyễn"),
        ).toBeInTheDocument();
        fireEvent.click(within(before).getByRole("button", { name: "Đóng" }));

        fireEvent.click(await screen.findByRole("button", { name: action }));
        const form = await screen.findByRole("dialog", { name: title });
        if (action === "Hủy") {
            fireEvent.change(within(form).getByLabelText("Lý do hủy"), {
                target: { value: "Trường đóng cửa" },
            });
        }
        fireEvent.click(within(form).getByRole("button", { name: submit }));
        await screen.findByRole("button", { name: "Chi tiết" });

        const after = await openTrip(manifest);
        expect(await within(after).findByText("07:30:00")).toBeInTheDocument();
        expect(
            within(after).getByText("Đang tải danh sách dự kiến…"),
        ).toBeInTheDocument();
        expect(within(after).queryByText("An Nguyễn")).not.toBeInTheDocument();
        await act(async () => refreshed.resolve(Response.json(manifest)));
        expect(await within(after).findByText("An Nguyễn")).toBeInTheDocument();
        if (action === "Hủy")
            expect(
                within(after).getByText(/Trường đóng cửa/),
            ).toBeInTheDocument();
    },
);
