import { fireEvent, render, screen, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { expect, it } from "vitest";
import { createAssignmentFixture } from "../../../../../fixtures/transport/passenger-assignments";
import { AssignmentBoard } from "./assignment-page";

function renderBoard() {
    const { plan, source } = createAssignmentFixture();
    render(
        <SWRConfig
            value={{ provider: () => new Map(), shouldRetryOnError: false }}
        >
            <AssignmentBoard plan={plan} source={source} />
        </SWRConfig>,
    );
}

it("shows only compatible points and refreshes the assignment and capacity after saving", async () => {
    renderBoard();
    const row = await screen.findByRole("row", { name: /An Minh/ });
    const select = within(row).getByRole<HTMLSelectElement>("combobox");
    const option = within(select).getByRole<HTMLOptionElement>("option", {
        name: /Đón trung tâm.*0\/1/,
    });
    expect(
        within(select).getByRole("option", { name: /Đón phía Bắc.*Hết chỗ/ }),
    ).toBeDisabled();
    expect(
        within(select).queryByRole("option", { name: /Điểm khác/ }),
    ).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: option.value } });
    fireEvent.click(within(row).getByRole("button", { name: "Lưu bố trí" }));
    expect(
        await within(row).findByText("Đón trung tâm, phiên bản 1"),
    ).toBeInTheDocument();
    expect(
        await within(row).findByRole("option", { name: /Đón trung tâm.*1\/1/ }),
    ).toBeInTheDocument();
});

it("handles no eligible route and an empty service date", async () => {
    renderBoard();
    expect(
        await screen.findByText("Chưa có tuyến chứa điểm đã duyệt."),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Ngày phục vụ"), {
        target: { value: "2026-11-24" },
    });
    expect(
        await screen.findByText("Chưa có nhu cầu đã duyệt cho ngày này."),
    ).toBeInTheDocument();
});
