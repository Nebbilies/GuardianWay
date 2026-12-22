"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { ArrowRight, RefreshCw } from "lucide-react";
import { ListPage } from "@/components/custom/list-page";
import { ErrorNotice } from "@/components/error-notice";
import { Button } from "@/components/ui/button";
import { getSchoolContext } from "@/modules/system/schools/contracts";
import { formatInstant, formatServiceDate } from "../late-absence/presentation";
import {
    stopChangeApi,
    stopChangeDirection,
    stopChangeStatus,
} from "./contracts";
import {
    DecisionStatus,
    directionLabels,
    queuePath,
    statusLabels,
} from "./presentation";

const queueColumns =
    "lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)_1rem]";

export function StopChangeList() {
    const router = useRouter();
    const search = useSearchParams();
    const statusParam = search.get("status");
    const status =
        statusParam === "all"
            ? undefined
            : (stopChangeStatus.safeParse(statusParam).data ?? "PENDING");
    const direction = stopChangeDirection.safeParse(
        search.get("direction"),
    ).data;
    const date = search.get("serviceDate") ?? "";
    const page = Math.min(
        100000,
        Math.max(1, Math.trunc(Number(search.get("page"))) || 1),
    );
    const school = useSWR("school-context", getSchoolContext);
    const query = useSWR(
        ["stop-change-queue", status, direction, date, page],
        () =>
            stopChangeApi.list({
                status,
                direction,
                serviceDate: date || undefined,
                page,
                limit: 10,
            }),
    );
    const metadata = query.data?.metadata;
    const previousPage =
        metadata?.previousPage == null
            ? null
            : Math.min(metadata.previousPage, Math.max(1, metadata.pageCount));
    const filterSuffix = search.size ? "?" + search.toString() : "";
    function setFilter(key: string, value: string) {
        const next = new URLSearchParams(search.toString());
        if (key !== "page") next.delete("page");
        if (value) next.set(key, value);
        else next.delete(key);
        router.push(queuePath + (next.size ? "?" + next.toString() : ""));
    }

    return (
        <ListPage
            title="Đổi điểm đón/trả"
            actions={
                <Button
                    type="button"
                    variant="outline"
                    onClick={() => void query.mutate()}
                    disabled={query.isValidating}
                >
                    <RefreshCw aria-hidden="true" /> Tải lại
                </Button>
            }
        >
            <div className="gw-filters">
                <label className="grid gap-1 text-sm font-medium">
                    Trạng thái
                    <select
                        className="h-10 rounded-md border bg-card px-2"
                        value={status ?? "all"}
                        onChange={(event) =>
                            setFilter("status", event.target.value)
                        }
                    >
                        <option value="all">Tất cả</option>
                        {Object.entries(statusLabels).map(([value, label]) => (
                            <option key={value} value={value}>
                                {label}
                            </option>
                        ))}
                    </select>
                </label>
                <label className="grid gap-1 text-sm font-medium">
                    Ngày phục vụ
                    <input
                        className="h-10 rounded-md border bg-card px-2"
                        type="date"
                        value={date}
                        onChange={(event) =>
                            setFilter("serviceDate", event.target.value)
                        }
                    />
                </label>
                <label className="grid gap-1 text-sm font-medium">
                    Chiều chuyến
                    <select
                        className="h-10 rounded-md border bg-card px-2"
                        value={direction ?? ""}
                        onChange={(event) =>
                            setFilter("direction", event.target.value)
                        }
                    >
                        <option value="">Cả hai chiều</option>
                        {Object.entries(directionLabels).map(
                            ([value, label]) => (
                                <option key={value} value={value}>
                                    {label}
                                </option>
                            ),
                        )}
                    </select>
                </label>
            </div>
            <div className="gw-table-panel">
                {query.error && (
                    <div className="px-4 py-3">
                        <ErrorNotice error={query.error} />
                    </div>
                )}
                {query.isLoading && (
                    <p
                        className="px-4 py-3 text-sm text-muted-foreground"
                        role="status"
                    >
                        Đang tải yêu cầu…
                    </p>
                )}
                {!query.error && query.data?.data.length === 0 && (
                    <p
                        className="px-4 py-3 text-sm text-muted-foreground"
                        role="status"
                    >
                        {metadata?.totalCount
                            ? "Trang này không còn yêu cầu."
                            : "Không có yêu cầu phù hợp với bộ lọc."}
                    </p>
                )}
                {!!query.data?.data.length && (
                    <>
                        <div
                            className={`hidden gap-4 border-b bg-muted px-4 py-3 text-sm font-semibold text-foreground lg:grid ${queueColumns}`}
                            aria-hidden="true"
                        >
                            <span>Học sinh</span>
                            <span>Ngày và chiều</span>
                            <span>Điểm lúc gửi và điểm xin đổi</span>
                            <span>Trạng thái</span>
                            <span />
                        </div>
                        <ul className="divide-y" role="list">
                            {query.data.data.map((row) => (
                                <li key={row.id}>
                                    <Link
                                        href={
                                            queuePath +
                                            "/" +
                                            row.id +
                                            filterSuffix
                                        }
                                        className={`grid min-w-0 gap-x-4 gap-y-2 px-4 py-3 wrap-anywhere hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:items-start ${queueColumns}`}
                                    >
                                        <span className="min-w-0">
                                            <span className="block font-semibold">
                                                {row.student.name}
                                            </span>
                                            <span className="text-sm text-muted-foreground">
                                                {row.student.code}
                                            </span>
                                        </span>
                                        <span className="min-w-0 text-sm">
                                            <span className="block">
                                                {formatServiceDate(
                                                    row.serviceDate,
                                                )}
                                            </span>
                                            {directionLabels[row.direction]}
                                        </span>
                                        <span className="min-w-0 space-y-1 text-sm">
                                            <span className="block text-muted-foreground">
                                                <span className="sr-only">
                                                    Điểm lúc gửi{" "}
                                                </span>
                                                {row.fromStop.name}
                                            </span>
                                            <span className="flex gap-2 font-medium">
                                                <ArrowRight
                                                    aria-hidden="true"
                                                    className="mt-0.5 size-4 shrink-0"
                                                />
                                                <span>
                                                    <span className="sr-only">
                                                        Điểm xin đổi{" "}
                                                    </span>
                                                    {row.requestedStop.name}
                                                </span>
                                            </span>
                                        </span>
                                        <span className="min-w-0">
                                            <DecisionStatus
                                                status={row.status}
                                            />
                                            {school.data && (
                                                <span className="mt-1 block text-xs text-muted-foreground">
                                                    {formatInstant(
                                                        row.submittedAt,
                                                        school.data.timezone,
                                                    )}
                                                </span>
                                            )}
                                        </span>
                                        <ArrowRight
                                            className="hidden size-4 text-muted-foreground lg:block"
                                            aria-hidden="true"
                                        />
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
                {metadata &&
                    (previousPage !== null || metadata.nextPage !== null) && (
                        <nav
                            className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3"
                            aria-label="Trang yêu cầu"
                        >
                            <Button
                                variant="outline"
                                disabled={previousPage === null}
                                onClick={() =>
                                    setFilter("page", String(previousPage))
                                }
                            >
                                Trang trước
                            </Button>
                            <span className="text-sm tabular-nums">
                                {metadata.currentPage <= metadata.pageCount
                                    ? `${metadata.currentPage} / ${metadata.pageCount}`
                                    : `Trang ${metadata.currentPage}`}
                            </span>
                            <Button
                                variant="outline"
                                disabled={metadata.nextPage === null}
                                onClick={() =>
                                    setFilter("page", String(metadata.nextPage))
                                }
                            >
                                Trang sau
                            </Button>
                        </nav>
                    )}
            </div>
        </ListPage>
    );
}
