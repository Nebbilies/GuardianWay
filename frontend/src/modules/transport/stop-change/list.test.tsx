import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";
import { stopChangeApi } from "./contracts";
import { StopChangeList } from "./list";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push }),
    useSearchParams: () => new URLSearchParams("direction=PICKUP&page=2"),
}));
vi.mock("@/modules/system/schools/contracts", () => ({
    getSchoolContext: async () => ({ timezone: "Asia/Ho_Chi_Minh" }),
}));

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

it("keeps the way back to an earlier page after its last request is decided", async () => {
    vi.spyOn(stopChangeApi, "list").mockResolvedValue({
        data: [],
        metadata: {
            currentPage: 2,
            isFirstPage: false,
            isLastPage: true,
            previousPage: 1,
            nextPage: null,
            pageCount: 1,
            totalCount: 10,
        },
    });
    render(
        <SWRConfig value={{ provider: () => new Map() }}>
            <StopChangeList />
        </SWRConfig>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Trang trước" }));
    expect(push).toHaveBeenCalledWith(
        "/admin/stop-changes?direction=PICKUP&page=1",
    );
});
