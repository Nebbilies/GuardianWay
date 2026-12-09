"use client";

import { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { toast } from "sonner";
import { useConfirmAction } from "@/components/custom/confirm-action";
import { DataTable } from "@/components/custom/data-table";
import { ListPage } from "@/components/custom/list-page";
import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getErrorMessage } from "@/lib/i18n";
import { planApi } from "./contracts";
import {
    assignmentApi,
    type AssignmentList,
    type AssignmentRow,
    type AssignmentTarget,
} from "./assignment-contracts";

type AssignmentPlan = AssignmentList["plan"] & { referenceDate: string };
type Route = AssignmentList["routes"][number];
const tripStates: Record<string, string> = {
    PLANNED: "Đã lên lịch",
    OPEN: "Đang chạy",
    COMPLETED: "Đã hoàn tất",
    CANCELLED: "Đã hủy",
};

function AssignmentActions({
    row,
    routes,
    planId,
    busy,
    submit,
}: {
    row: AssignmentRow;
    routes: Route[];
    planId: string;
    busy: boolean;
    submit: (row: AssignmentRow, target: AssignmentTarget | null) => void;
}) {
    const [selected, setSelected] = useState("");
    const options = routes.flatMap((route) =>
        route.stops
            .filter((point) => point.stopId === row.approvedStop.id)
            .map((point) => ({
                route,
                point,
                blocked: route.trips.some((trip) => trip.started)
                    ? "Chuyến đã bắt đầu"
                    : route.assignedCount >= route.capacity &&
                        row.assignment?.routeId !== route.id
                      ? "Hết chỗ"
                      : "",
            })),
    );
    const option = options.find(({ point }) => point.id === selected);
    const locked = row.trips.some((trip) => trip.started);
    const unchanged = row.assignment?.plannedStopId === selected;
    const removable = row.assignment?.planVersionId === planId;
    return (
        <div className="space-y-2">
            {locked ? (
                <p>Chuyến đã bắt đầu. Chỉ xem bố trí.</p>
            ) : (
                <>
                    {options.length === 0 ? (
                        <p>Chưa có tuyến chứa điểm đã duyệt.</p>
                    ) : (
                        <select
                            aria-label={`Tuyến và điểm cho ${row.student.name}`}
                            className="border-input bg-background block max-w-full rounded-md border px-2 py-1.5"
                            value={selected}
                            disabled={busy}
                            onChange={(event) =>
                                setSelected(event.target.value)
                            }
                        >
                            <option value="">Chọn tuyến và điểm</option>
                            {options.map(({ route, point, blocked }) => (
                                <option
                                    key={point.id}
                                    value={point.id}
                                    disabled={Boolean(blocked)}
                                >
                                    {`${route.label} — ${point.name} (điểm ${point.sequenceNo}, ${point.plannedTime.slice(0, 5)}) — ${route.assignedCount}/${route.capacity} chỗ${blocked ? ` — ${blocked}` : ""}`}
                                </option>
                            ))}
                        </select>
                    )}
                    <div className="flex flex-wrap gap-2">
                        {options.length > 0 && (
                            <Button
                                size="sm"
                                disabled={
                                    busy ||
                                    !option ||
                                    Boolean(option.blocked) ||
                                    unchanged
                                }
                                onClick={() =>
                                    option &&
                                    submit(row, {
                                        routeId: option.route.id,
                                        plannedStopId: option.point.id,
                                    })
                                }
                            >
                                {row.assignment ? "Chuyển tuyến" : "Lưu bố trí"}
                            </Button>
                        )}
                        {removable && (
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => submit(row, null)}
                            >
                                Gỡ bố trí
                            </Button>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}

export function AssignmentBoard({
    plan,
    source = assignmentApi,
}: {
    plan: AssignmentPlan;
    source?: typeof assignmentApi;
}) {
    const referenceInRange =
        plan.referenceDate >= plan.effectiveFrom &&
        (!plan.effectiveTo || plan.referenceDate <= plan.effectiveTo);
    const [date, setDate] = useState(
        referenceInRange ? plan.referenceDate : plan.effectiveFrom,
    );
    const [page, setPage] = useState(1);
    const [busy, setBusy] = useState(false);
    const { confirm, dialog } = useConfirmAction();
    const validDate =
        date.length === 10 &&
        date >= plan.effectiveFrom &&
        (!plan.effectiveTo || date <= plan.effectiveTo);
    const { data, error, isValidating, mutate } = useSWR(
        validDate ? ["passenger-assignments", plan.id, date, page] : null,
        () => source.list(plan.id, date, page),
    );

    function submit(row: AssignmentRow, target: AssignmentTarget | null) {
        async function save() {
            setBusy(true);
            try {
                await source.save(plan.id, row.registrationDayId, {
                    expectedAssignmentId: row.assignment?.id ?? null,
                    target,
                });
                toast.success(target ? "Đã lưu bố trí." : "Đã gỡ bố trí.");
            } catch (error) {
                toast.error(getErrorMessage(error));
            } finally {
                await mutate().catch(() => undefined);
                setBusy(false);
            }
        }
        if (!row.assignment) {
            void save();
            return;
        }
        const destination = data?.routes.find(
            (route) => route.id === target?.routeId,
        );
        const nextPoint = destination?.stops.find(
            (point) => point.id === target?.plannedStopId,
        );
        const trips = [
            ...new Map(
                [...row.trips, ...(destination?.trips ?? [])].map((trip) => [
                    trip.id,
                    trip,
                ]),
            ).values(),
        ];
        const affected = trips
            .map(
                (trip) =>
                    `${trip.id.slice(0, 8)} (${tripStates[trip.status] ?? trip.status})`,
            )
            .join(", ");
        confirm({
            title: destination ? "Xác nhận chuyển tuyến" : "Xác nhận gỡ bố trí",
            description: `${row.student.name} đang ở ${row.assignment.route.label}, điểm ${row.assignment.point.name}. ${destination ? `Chuyển sang ${destination.label}, điểm ${nextPoint?.name}.` : "Gỡ bố trí cho ngày đã chọn."}${affected ? ` Chuyến liên quan ${affected}.` : ""}`,
            action: target ? "Chuyển tuyến" : "Gỡ bố trí",
            destructive: !target,
            run: save,
        });
    }

    return (
        <ListPage
            title="Bố trí học sinh"
            actions={
                <Button asChild variant="outline">
                    <Link href="/admin/routes">Phương án tuyến</Link>
                </Button>
            }
        >
            <div className="gw-filters items-end">
                <p className="font-medium">
                    Phiên bản {plan.versionNo} —{" "}
                    {plan.direction === "PICKUP" ? "Chiều đón" : "Chiều trả"}
                </p>
                <label className="space-y-1">
                    <span className="block text-sm font-medium">
                        Ngày phục vụ
                    </span>
                    <Input
                        type="date"
                        value={date}
                        min={plan.effectiveFrom}
                        max={plan.effectiveTo ?? undefined}
                        disabled={busy}
                        onChange={(event) => {
                            setDate(event.target.value);
                            setPage(1);
                        }}
                    />
                </label>
            </div>
            {!validDate ? (
                <p role="status">
                    Chọn ngày trong khoảng hiệu lực của phương án.
                </p>
            ) : (
                <DataTable
                    label="Học sinh đã duyệt"
                    rows={data?.data.map((row) => ({
                        ...row,
                        id: row.registrationDayId,
                    }))}
                    error={error}
                    refreshing={isValidating}
                    retry={() => void mutate()}
                    empty="Chưa có nhu cầu đã duyệt cho ngày này."
                    pagination={data?.metadata}
                    onPage={setPage}
                    pageSize={10}
                    columns={[
                        {
                            header: "Học sinh",
                            cell: (row) => (
                                <>
                                    <strong>{row.student.name}</strong>
                                    <small>{row.student.code}</small>
                                </>
                            ),
                        },
                        {
                            header: "Điểm đã duyệt",
                            cell: (row) => row.approvedStop.name,
                        },
                        {
                            header: "Bố trí hiện tại",
                            cell: (row) =>
                                row.assignment ? (
                                    <>
                                        <span>
                                            {row.assignment.route.label}, phiên
                                            bản {row.assignment.versionNo}
                                        </span>
                                        <small>
                                            {row.assignment.point.name} —{" "}
                                            {row.assignment.point.plannedTime.slice(
                                                0,
                                                5,
                                            )}
                                        </small>
                                    </>
                                ) : (
                                    "Chưa bố trí"
                                ),
                        },
                        {
                            header: "Thao tác",
                            cell: (row) => (
                                <AssignmentActions
                                    key={`${date}-${row.assignment?.id ?? "unassigned"}`}
                                    row={row}
                                    routes={data?.routes ?? []}
                                    planId={plan.id}
                                    busy={busy}
                                    submit={submit}
                                />
                            ),
                        },
                    ]}
                />
            )}
            {dialog}
        </ListPage>
    );
}

export function PassengerAssignmentsPage({ planId }: { planId: string }) {
    const { data, error, mutate } = useSWR(["route-plan", planId], () =>
        planApi.get(planId),
    );
    if (data?.status === "APPROVED" && data.effectiveFrom) {
        return (
            <AssignmentBoard
                key={data.id}
                plan={{ ...data, effectiveFrom: data.effectiveFrom }}
            />
        );
    }
    return (
        <ListPage
            title="Bố trí học sinh"
            actions={
                <Button asChild variant="outline">
                    <Link href="/admin/routes">Phương án tuyến</Link>
                </Button>
            }
        >
            {error ? (
                <>
                    <ErrorNotice error={error} />
                    <Button variant="outline" onClick={() => void mutate()}>
                        Thử lại
                    </Button>
                </>
            ) : (
                <p role="status">
                    {data
                        ? "Chọn phương án đã duyệt có ngày hiệu lực."
                        : "Đang tải phương án…"}
                </p>
            )}
        </ListPage>
    );
}
