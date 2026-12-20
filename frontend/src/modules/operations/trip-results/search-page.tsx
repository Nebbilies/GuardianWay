"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { PagedLookup } from "@/components/custom/paged-lookup";
import { ListPage } from "@/components/custom/list-page";
import { TemporalField } from "@/components/custom/temporal-field";
import { ResultTripBadge } from "./badges";
import { getSchoolContext } from "@/modules/system/schools/contracts";
import { studentApi } from "@/modules/records/students/contracts";
import { buildQuery } from "@/lib/api-client";
import {
    isDate,
    isId,
    resultApi,
    validRange,
    type ResultFilters,
} from "./contracts";
import { directionLabel, displayDate, timestamp } from "./presentation";
import {
    inputClass,
    noRetry,
    panel,
    ResultPagination,
    ResultError,
    resultsPath,
    ResultTable,
    ScopedResultPage,
} from "./scoped-page";

export function readFilters(
    params: Pick<URLSearchParams, "get">,
    today: string,
): ResultFilters {
    const dateFrom = params.get("dateFrom") ?? today;
    const dateTo = params.get("dateTo") ?? dateFrom;
    const direction = params.get("direction");
    const studentId = params.get("studentId") ?? "";
    const tripId = params.get("tripId") ?? "";
    const page = Number(params.get("page") ?? 1);
    return {
        dateFrom: isDate(dateFrom) ? dateFrom : "",
        dateTo: isDate(dateTo) ? dateTo : "",
        direction:
            direction === "PICKUP" || direction === "DROPOFF"
                ? direction
                : undefined,
        studentId: isId(studentId) ? studentId : undefined,
        tripId: isId(tripId) ? tripId : undefined,
        page: Number.isInteger(page) && page > 0 && page <= 100_000 ? page : 1,
    };
}

function Filters({
    initial,
    scope,
    apply,
}: {
    initial: ResultFilters;
    scope: string;
    apply: (filters: ResultFilters) => void;
}) {
    const [filters, setFilters] = useState(initial);
    const [invalid, setInvalid] = useState(false);
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const valid = validRange(filters.dateFrom, filters.dateTo);
        setInvalid(!valid);
        if (valid) apply({ ...filters, page: 1 });
    }
    return (
        <form
            onSubmit={submit}
            className={
                panel +
                " grid items-end gap-4 p-4 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1.3fr_auto]"
            }
        >
            <TemporalField
                type="date"
                label="Từ ngày"
                required
                value={filters.dateFrom}
                onValueChange={(dateFrom) =>
                    setFilters({
                        ...filters,
                        dateFrom,
                        dateTo:
                            filters.dateTo >= dateFrom
                                ? filters.dateTo
                                : dateFrom,
                    })
                }
            />
            <TemporalField
                type="date"
                label="Đến ngày"
                required
                value={filters.dateTo}
                onValueChange={(dateTo) => setFilters({ ...filters, dateTo })}
            />
            <label className="grid gap-2 text-sm font-medium">
                Chiều chuyến
                <select
                    className={inputClass}
                    value={filters.direction ?? ""}
                    onChange={(e) =>
                        setFilters({
                            ...filters,
                            direction:
                                e.target.value === "PICKUP"
                                    ? "PICKUP"
                                    : e.target.value === "DROPOFF"
                                      ? "DROPOFF"
                                      : undefined,
                        })
                    }
                >
                    <option value="">Cả hai chiều</option>
                    <option value="PICKUP">Đón</option>
                    <option value="DROPOFF">Trả</option>
                </select>
            </label>
            <div>
                <PagedLookup
                    cacheKey={["result-students", scope]}
                    label="Học sinh"
                    value={filters.studentId ?? ""}
                    onChange={(studentId) =>
                        setFilters({ ...filters, studentId })
                    }
                    load={studentApi.list}
                    describe={(student) =>
                        student.fullName + " (" + student.studentCode + ")"
                    }
                    resolveLabel={async (id) =>
                        (await studentApi.get(id)).fullName
                    }
                />
                {filters.studentId && (
                    <button
                        type="button"
                        className="mt-1 text-sm text-primary underline"
                        onClick={() =>
                            setFilters({ ...filters, studentId: undefined })
                        }
                    >
                        Bỏ chọn học sinh
                    </button>
                )}
            </div>
            <Button type="submit">Tra cứu</Button>
            {invalid && (
                <p
                    role="alert"
                    className="text-sm text-destructive sm:col-span-full"
                >
                    Chọn khoảng ngày hợp lệ, tối đa 31 ngày.
                </p>
            )}
        </form>
    );
}

function Search({ scope }: { scope: string }) {
    const params = useSearchParams();
    const router = useRouter();
    const { data: school } = useSWR(
        ["result-school", scope],
        getSchoolContext,
        noRetry,
    );
    const today = school
        ? new Intl.DateTimeFormat("sv-SE", {
              timeZone: school.timezone,
          }).format(new Date())
        : "";
    const filters = readFilters(params, today);
    const ready = validRange(filters.dateFrom, filters.dateTo);
    const query = buildQuery(filters);
    const list = useSWR(
        ready ? ["result-search", scope, query] : null,
        () => resultApi.list(filters),
        noRetry,
    );
    const data = list.data;
    const apply = (next: ResultFilters) =>
        router.push(resultsPath + "?" + buildQuery(next));
    return (
        <ListPage title="Kết quả chuyến">
            <Filters
                key={query}
                scope={scope}
                initial={filters}
                apply={apply}
            />
            {filters.tripId && (
                <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                        apply({ ...filters, tripId: undefined, page: 1 })
                    }
                >
                    Bỏ giới hạn chuyến
                </Button>
            )}
            {!ready && (
                <p className="text-sm text-muted-foreground">
                    Chọn khoảng ngày để tra cứu.
                </p>
            )}
            {list.error ? (
                <ResultError
                    error={list.error}
                    retry={() => void list.mutate()}
                />
            ) : list.isLoading ? (
                <p role="status">Đang tải chuyến…</p>
            ) : data?.data.length === 0 ? (
                <p
                    role="status"
                    className="py-8 text-center text-muted-foreground"
                >
                    Không có chuyến phù hợp với bộ lọc.
                </p>
            ) : (
                data && (
                    <>
                        <ResultTable
                            columns={[
                                "Ngày phục vụ",
                                "Chiều",
                                "Giờ dự kiến",
                                "Xe dự kiến",
                                "Trạng thái",
                                "Thao tác",
                            ]}
                        >
                            {data.data.map((trip) => (
                                <tr key={trip.id} className="hover:bg-muted/30">
                                    <td className="px-4 py-3 font-medium tabular-nums">
                                        {displayDate(trip.serviceDate)}
                                    </td>
                                    <td className="px-4 py-3">
                                        {directionLabel[trip.direction]}
                                    </td>
                                    <td className="px-4 py-3 tabular-nums">
                                        {timestamp(
                                            trip.plannedStartAt,
                                            data.metadata.schoolTimezone,
                                        )}
                                    </td>
                                    <td className="px-4 py-3">
                                        {trip.plannedVehicleCode ??
                                            "Chưa có mã xe"}
                                    </td>
                                    <td className="px-4 py-3">
                                        <ResultTripBadge status={trip.status} />
                                    </td>
                                    <td className="px-4 py-3">
                                        <Button
                                            asChild
                                            size="sm"
                                            variant="outline"
                                        >
                                            <Link
                                                aria-label={
                                                    "Xem chuyến " +
                                                    directionLabel[
                                                        trip.direction
                                                    ].toLowerCase() +
                                                    " ngày " +
                                                    displayDate(
                                                        trip.serviceDate,
                                                    ) +
                                                    " lúc " +
                                                    timestamp(
                                                        trip.plannedStartAt,
                                                        data.metadata
                                                            .schoolTimezone,
                                                    )
                                                }
                                                href={
                                                    resultsPath +
                                                    "/" +
                                                    trip.id +
                                                    "?" +
                                                    buildQuery({
                                                        date: trip.serviceDate,
                                                        studentId:
                                                            filters.studentId,
                                                        back: query,
                                                    })
                                                }
                                            >
                                                Xem chuyến
                                            </Link>
                                        </Button>
                                    </td>
                                </tr>
                            ))}
                        </ResultTable>
                        <ResultPagination
                            metadata={data.metadata}
                            onPageChange={(page) => apply({ ...filters, page })}
                        />
                    </>
                )
            )}
        </ListPage>
    );
}

export function TripResultsSearchPage() {
    return (
        <ScopedResultPage>
            {(scope) => <Search scope={scope} />}
        </ScopedResultPage>
    );
}
