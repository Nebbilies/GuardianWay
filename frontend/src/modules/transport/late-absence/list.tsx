"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { Choice, ChoiceField } from "@/components/custom/choice-field";
import { DataTable } from "@/components/custom/data-table";
import { Input } from "@/components/ui/input";
import { ListPage } from "@/components/custom/list-page";
import { Button } from "@/components/ui/button";
import { lateAbsenceApi, type LateAbsenceQuery } from "./contracts";
import { lateAbsenceDetailPath } from "./paths";
import {
    AttendanceLabel,
    DirectionLabel,
    formatInstant,
    formatServiceDate,
    LateAbsenceStatusBadge,
} from "./presentation";

const pageSize = 10;

export function LateAbsenceList() {
    const [status, setStatus] = useState<LateAbsenceQuery["status"]>();
    const [direction, setDirection] = useState<LateAbsenceQuery["direction"]>();
    const [serviceDate, setServiceDate] = useState("");
    const [page, setPage] = useState(1);
    const query = useSWR(
        ["late-absence-queue", status, direction, serviceDate, page],
        () =>
            lateAbsenceApi.queue({
                page,
                limit: pageSize,
                status,
                direction,
                serviceDate: serviceDate || undefined,
            }),
        { revalidateOnFocus: true },
    );

    function clearFilters() {
        setStatus(undefined);
        setDirection(undefined);
        setServiceDate("");
        setPage(1);
    }

    return (
        <ListPage title="Báo nghỉ muộn">
            <div className="gw-filters justify-between">
                <div className="flex flex-wrap gap-3">
                    <ChoiceField
                        aria-label="Lọc trạng thái"
                        value={status ?? ""}
                        placeholder="Tất cả trạng thái"
                        onValueChange={(value) => {
                            setStatus(
                                value
                                    ? (value as LateAbsenceQuery["status"])
                                    : undefined,
                            );
                            setPage(1);
                        }}
                    >
                        <Choice value="">Tất cả trạng thái</Choice>
                        <Choice value="PENDING_COORDINATOR">
                            Chờ điều phối
                        </Choice>
                        <Choice value="NEEDS_CLARIFICATION">Cần làm rõ</Choice>
                    </ChoiceField>
                    <ChoiceField
                        aria-label="Lọc chiều chuyến"
                        value={direction ?? ""}
                        placeholder="Tất cả chiều"
                        onValueChange={(value) => {
                            setDirection(
                                value
                                    ? (value as LateAbsenceQuery["direction"])
                                    : undefined,
                            );
                            setPage(1);
                        }}
                    >
                        <Choice value="">Tất cả chiều</Choice>
                        <Choice value="PICKUP">Chiều đón</Choice>
                        <Choice value="DROPOFF">Chiều trả</Choice>
                    </ChoiceField>
                    <Input
                        type="date"
                        aria-label="Lọc ngày phục vụ"
                        value={serviceDate}
                        onChange={(event) => {
                            setServiceDate(event.target.value);
                            setPage(1);
                        }}
                        className="w-auto bg-card"
                    />
                    {(status || direction || serviceDate) && (
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={clearFilters}
                        >
                            Xóa bộ lọc
                        </Button>
                    )}
                </div>
            </div>
            <DataTable
                label="Danh sách báo nghỉ muộn"
                rows={query.error ? undefined : query.data?.data}
                pagination={query.data?.metadata}
                error={query.error}
                refreshing={query.isValidating}
                onPage={setPage}
                pageSize={pageSize}
                retry={() => void query.mutate()}
                empty="Không có yêu cầu báo nghỉ muộn."
                clearFilters={
                    status || direction || serviceDate
                        ? clearFilters
                        : undefined
                }
                columns={[
                    {
                        header: "Học sinh",
                        cell: (row) => (
                            <div className="flex min-w-40 flex-col gap-0.5">
                                <span className="font-semibold">
                                    {row.context?.student.fullName ?? "—"}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {row.context?.student.code ?? row.studentId}
                                </span>
                            </div>
                        ),
                    },
                    {
                        header: "Chuyến",
                        cell: (row) => (
                            <div className="flex min-w-36 flex-col gap-1">
                                <span>
                                    <DirectionLabel direction={row.direction} />
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {formatServiceDate(row.serviceDate)}
                                </span>
                            </div>
                        ),
                    },
                    {
                        header: "Điểm danh",
                        cell: (row) =>
                            row.context ? (
                                <span className="text-sm">
                                    {AttendanceLabel({
                                        status: row.context.attendance.status,
                                    })}
                                </span>
                            ) : (
                                "—"
                            ),
                    },
                    {
                        header: "Trạng thái",
                        cell: (row) => (
                            <LateAbsenceStatusBadge status={row.status} />
                        ),
                    },
                    {
                        header: "Gửi lúc",
                        cell: (row) => (
                            <time className="whitespace-nowrap text-sm tabular-nums">
                                {formatInstant(
                                    row.submittedAt,
                                    row.relatedTrip?.timezone,
                                )}
                            </time>
                        ),
                    },
                    {
                        header: "Thao tác",
                        cell: (row) => (
                            <Button variant="outline" size="sm" asChild>
                                <Link
                                    href={lateAbsenceDetailPath(row.id)}
                                    aria-label={
                                        "Xem chi tiết báo nghỉ của " +
                                        (row.context?.student.fullName ??
                                            "học sinh")
                                    }
                                >
                                    Xem chi tiết
                                </Link>
                            </Button>
                        ),
                    },
                ]}
            />
        </ListPage>
    );
}
