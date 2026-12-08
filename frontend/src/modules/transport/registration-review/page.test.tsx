import {
    act,
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWRConfig } from "swr";
import { ReviewPage } from "./page";
import type { ReviewRegistration } from "./contracts";
import type { Stop } from "@/modules/planning/stops/contracts";

const uid = (n: number) =>
    "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const school = {
    id: uid(1),
    code: "REAL",
    name: "Trường Bình An",
    timezone: "Asia/Ho_Chi_Minh",
};
const admin = {
    id: uid(2),
    name: "Điều phối",
    email: "admin@example.org",
    role: "ADMIN",
    schoolId: school.id,
};
const point: Stop = {
    id: uid(3),
    schoolId: school.id,
    code: "BEN",
    name: "Bến An",
    address: "12 đường Bến An",
    latitude: 10,
    longitude: 106,
    kind: "SERVICE_POINT",
    allowsPickup: true,
    allowsDropoff: true,
    status: "ACTIVE",
    accessNote: null,
    deletedAt: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
};
const pending: ReviewRegistration = {
    id: uid(4),
    student: { id: uid(5), code: "HS01", name: "Hà Lê" },
    status: "PENDING",
    submittedAt: "2026-12-01T01:00:00Z",
    submittedBy: "Hoa Lê",
    review: null,
    reviewNote: null,
    days: ["PICKUP", "DROPOFF"].map((direction, i) => ({
        id: uid(6 + i),
        serviceDate: "2026-12-20",
        direction: direction as "PICKUP" | "DROPOFF",
        requestedStop: { id: point.id, code: point.code, name: point.name },
        requestedAddress: "Bên cổng",
        approvedStop: null,
    })),
};
const approved = (row: ReviewRegistration): ReviewRegistration => ({
    ...row,
    status: "APPROVED",
    review: {
        reviewer: "Người duyệt trên máy chủ",
        reviewedAt: "2026-12-02T02:00:00Z",
    },
    days: row.days.map((day) => ({ ...day, approvedStop: day.requestedStop })),
});
function page(
    data: ReviewRegistration[],
    currentPage = 1,
    totalCount = data.length,
) {
    const pageCount = Math.ceil(totalCount / 10);
    return {
        data,
        metadata: {
            currentPage,
            pageCount,
            totalCount,
            previousPage: currentPage > 1 ? currentPage - 1 : null,
            nextPage: currentPage < pageCount ? currentPage + 1 : null,
            isFirstPage: currentPage === 1,
            isLastPage: currentPage >= pageCount,
        },
    };
}
function mockApi({
    records = [structuredClone(pending)],
    review,
    failList = () => false,
    failDetail = () => false,
    context = school,
    points = () => [point],
}: {
    records?: ReviewRegistration[];
    review?: (
        row: ReviewRegistration,
        action: string,
        body: Record<string, unknown>,
    ) => Promise<Response>;
    failList?: () => boolean;
    failDetail?: () => boolean;
    context?: typeof school;
    points?: () => Stop[];
} = {}) {
    const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
        expect(init.credentials).toBe("include");
        const url = new URL(input),
            path = url.pathname;
        if (path === "/api/auth/me")
            return Response.json({ user: { ...admin, schoolId: context.id } });
        if (path === "/api/school-context") return Response.json(context);
        if (path === "/api/bus-stops")
            return Response.json({ ...page([]), data: points() });
        if (path === "/api/service-registrations") {
            if (failList())
                return Response.json(
                    { code: "SERVICE_UNAVAILABLE" },
                    { status: 503 },
                );
            const term = url.searchParams.get("search")?.toLowerCase() ?? "";
            const rows = records.filter(
                (row) =>
                    row.status === url.searchParams.get("status") &&
                    (row.student.name.toLowerCase().includes(term) ||
                        row.student.code.toLowerCase().includes(term)),
            );
            const number = Number(url.searchParams.get("page"));
            return Response.json(
                page(
                    rows.slice((number - 1) * 10, number * 10),
                    number,
                    rows.length,
                ),
            );
        }
        const row = records.find((row) => path.split("/")[3] === row.id);
        if (!row) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
        if (init.method === "GET")
            return failDetail()
                ? Response.json(
                      { code: "SERVICE_UNAVAILABLE" },
                      { status: 503 },
                  )
                : Response.json(row);
        const action = path.split("/")[4],
            body = JSON.parse(String(init.body));
        if (review) return review(row, action, body);
        Object.assign(
            row,
            action === "approve"
                ? approved(row)
                : {
                      ...row,
                      status: "REJECTED",
                      reviewNote: body.reviewNote,
                      review: {
                          reviewer: "Người duyệt trên máy chủ",
                          reviewedAt: "2026-12-02T02:00:00Z",
                      },
                  },
        );
        return Response.json(row);
    });
    vi.stubGlobal("fetch", fetch);
    return { fetch, records };
}
function show(props: Parameters<typeof ReviewPage>[0]) {
    return render(
        <SWRConfig
            value={{
                provider: () => new Map(),
                shouldRetryOnError: false,
                dedupingInterval: 0,
            }}
        >
            <ReviewPage {...props} />
        </SWRConfig>,
    );
}
beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
    window.sessionStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});
describe("live registration workspace", () => {
    it("loads a real school queue and sends filters and pagination to the backend", async () => {
        const records = Array.from({ length: 11 }, (_, i) => ({
            ...structuredClone(pending),
            id: uid(20 + i),
            student: {
                ...pending.student,
                code: "HS" + (20 + i),
                name: "Học sinh " + i,
            },
        }));
        const api = mockApi({ records });
        show({ initialStatus: "PENDING" });
        expect(
            await screen.findByRole("link", {
                name: "Xem chi tiết đăng ký của Học sinh 0",
            }),
        ).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Sau" }));
        expect(
            await screen.findByRole("link", {
                name: "Xem chi tiết đăng ký của Học sinh 10",
            }),
        ).toBeInTheDocument();
        fireEvent.change(
            screen.getByRole("textbox", {
                name: "Tìm theo tên hoặc mã học sinh",
            }),
            { target: { value: "HS25" } },
        );
        expect(
            await screen.findByRole("link", {
                name: "Xem chi tiết đăng ký của Học sinh 5",
            }),
        ).toBeInTheDocument();
        await waitFor(() =>
            expect(
                api.fetch.mock.calls.some(
                    ([url]) =>
                        url.includes("search=HS25") && url.includes("page=1"),
                ),
            ).toBe(true),
        );
        fireEvent.click(screen.getByRole("button", { name: "Đã duyệt" }));
        await waitFor(() =>
            expect(
                api.fetch.mock.calls.some(([url]) =>
                    url.includes("status=APPROVED"),
                ),
            ).toBe(true),
        );
        await waitFor(() =>
            expect(
                screen.getByRole("table", { name: "Danh sách đăng ký xe" }),
            ).toHaveAttribute("aria-busy", "false"),
        );
        expect(
            screen.queryByRole("link", {
                name: "Xem chi tiết đăng ký của Học sinh 5",
            }),
        ).not.toBeInTheDocument();
    });
    it("posts persisted day IDs, displays the server decision and reloads it after reopening", async () => {
        const api = mockApi();
        show({ id: pending.id });
        await waitFor(() =>
            expect(
                screen.getByRole("button", { name: "Duyệt đơn" }),
            ).toBeEnabled(),
        );
        fireEvent.click(screen.getByRole("button", { name: "Duyệt đơn" }));
        fireEvent.click(
            within(screen.getByRole("dialog")).getByRole("button", {
                name: "Xác nhận duyệt",
            }),
        );
        expect(
            await screen.findByRole("heading", { name: "Đã duyệt đăng ký" }),
        ).toBeInTheDocument();
        expect(
            screen.getByText("Người duyệt trên máy chủ"),
        ).toBeInTheDocument();
        const posts = api.fetch.mock.calls.filter(
            ([, init]) => init?.method === "POST",
        );
        expect(posts).toHaveLength(1);
        expect(JSON.parse(String(posts[0][1]!.body))).toEqual({
            assignments: pending.days.map((day) => ({
                registrationDayId: day.id,
                approvedStopId: point.id,
            })),
        });
        expect(window.sessionStorage.length).toBe(0);
        cleanup();
        show({ initialStatus: "APPROVED" });
        expect(
            await screen.findByRole("link", {
                name: "Xem chi tiết đăng ký của Hà Lê",
            }),
        ).toBeInTheDocument();
    });
    it("keeps rejection pending until the server confirms, blocks double submits and preserves the reason on failure", async () => {
        let release!: (response: Response) => void;
        let failedDetail = false;
        const api = mockApi({
            failDetail: () => failedDetail,
            review: () =>
                new Promise((resolve) => {
                    release = resolve;
                }),
        });
        show({ id: pending.id });
        fireEvent.click(await screen.findByRole("button", { name: "Từ chối" }));
        fireEvent.change(screen.getByRole("textbox", { name: /Lý do/ }), {
            target: { value: "Ngoài phạm vi" },
        });
        const confirm = screen.getByRole("button", {
            name: "Xác nhận từ chối",
        });
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await waitFor(() => expect(release).toBeTypeOf("function"));
        expect(
            screen.queryByRole("heading", { name: "Đã từ chối đăng ký" }),
        ).not.toBeInTheDocument();
        expect(
            screen.getByRole("button", { name: "Đang lưu…" }),
        ).toBeDisabled();
        await act(async () => {
            failedDetail = true;
            release(
                Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 }),
            );
        });
        expect(
            screen.getByRole("button", { name: "Xác nhận từ chối" }),
        ).toBeEnabled();
        expect(screen.getByRole("textbox", { name: /Lý do/ })).toHaveValue(
            "Ngoài phạm vi",
        );
        expect(
            api.fetch.mock.calls.filter(([, init]) => init?.method === "POST"),
        ).toHaveLength(1);
        expect(
            api.fetch.mock.calls.filter(
                ([url, init]) =>
                    url.endsWith("/service-registrations/" + pending.id) &&
                    init?.method === "GET",
            ),
        ).toHaveLength(2);
    });
    it("shows the full error view when the initial detail load fails", async () => {
        let failed = true;
        mockApi({ failDetail: () => failed });
        show({ id: pending.id });
        expect(await screen.findByRole("alert")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Từ chối" })).toBeNull();
        failed = false;
        fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
        expect(
            await screen.findByRole("button", { name: "Từ chối" }),
        ).toBeInTheDocument();
    });
    it("persists a rejection reason and reads the rejected record from the server", async () => {
        const api = mockApi();
        show({ id: pending.id });
        fireEvent.click(await screen.findByRole("button", { name: "Từ chối" }));
        fireEvent.change(screen.getByRole("textbox", { name: /Lý do/ }), {
            target: { value: "  Ngoài phạm vi  " },
        });
        fireEvent.click(
            screen.getByRole("button", { name: "Xác nhận từ chối" }),
        );
        expect(
            await screen.findByRole("heading", { name: "Đã từ chối đăng ký" }),
        ).toBeInTheDocument();
        expect(api.records[0].reviewNote).toBe("Ngoài phạm vi");
    });
    it("shows server overlap conflicts without inventing an approval", async () => {
        mockApi({
            review: async () =>
                Response.json(
                    { code: "REGISTRATION_DAY_CONFLICT" },
                    { status: 409 },
                ),
        });
        show({ id: pending.id });
        await waitFor(() =>
            expect(
                screen.getByRole("button", { name: "Duyệt đơn" }),
            ).toBeEnabled(),
        );
        fireEvent.click(screen.getByRole("button", { name: "Duyệt đơn" }));
        fireEvent.click(screen.getByRole("button", { name: "Xác nhận duyệt" }));
        expect(
            await screen.findByText(/Có ngày và chiều trùng/),
        ).toBeInTheDocument();
        expect(
            screen.queryByRole("heading", { name: "Đã duyệt đăng ký" }),
        ).not.toBeInTheDocument();
    });
    it("retries queue loading and supports schools outside the demo dataset", async () => {
        let failed = true;
        mockApi({
            failList: () => failed,
            context: { ...school, id: uid(99), name: "Trường khác" },
        });
        show({ initialStatus: "PENDING" });
        expect(await screen.findByRole("alert")).toBeInTheDocument();
        failed = false;
        fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
        expect(
            await screen.findByRole("link", {
                name: "Xem chi tiết đăng ký của Hà Lê",
            }),
        ).toBeInTheDocument();
    });
});
