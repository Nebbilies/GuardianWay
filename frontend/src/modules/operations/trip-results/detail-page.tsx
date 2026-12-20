"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Clock, MapPin } from "lucide-react";
import useSWR from "swr";
import { ListPage } from "@/components/custom/list-page";
import { Button } from "@/components/ui/button";
import { ApiError, buildQuery } from "@/lib/api-client";
import { isDate, isId, resultApi, type TripResult } from "./contracts";
import { directionLabel, displayDate, timestamp } from "./presentation";
import { AttendanceBadge, DispositionBadge, ResultTripBadge } from "./badges";
import { PupilJournal } from "./journals";
import {
    noRetry,
    panel,
    ResultError,
    ResultPagination,
    resultsPath,
    ResultTable,
    ScopedResultPage,
} from "./scoped-page";

function Milestones({ trip, zone }: { trip: TripResult; zone: string }) {
    return (
        <section
            className={panel + " grid gap-4 p-5"}
            aria-label="Tóm tắt chuyến"
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">
                    Chuyến {directionLabel[trip.direction].toLowerCase()} ngày{" "}
                    {displayDate(trip.serviceDate)}
                </h2>
                <ResultTripBadge status={trip.status} />
            </div>
            <dl className="grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-4">
                <div>
                    <dt className="text-muted-foreground">Dự kiến</dt>
                    <dd>{timestamp(trip.plannedStartAt, zone)}</dd>
                </div>
                <div>
                    <dt className="text-muted-foreground">Bắt đầu</dt>
                    <dd>{timestamp(trip.startedAt, zone, true)}</dd>
                </div>
                <div>
                    <dt className="text-muted-foreground">
                        {trip.cancelledAt ? "Đã hủy lúc" : "Kết thúc"}
                    </dt>
                    <dd>
                        {timestamp(
                            trip.cancelledAt ?? trip.completedAt,
                            zone,
                            true,
                        )}
                    </dd>
                </div>
                <div>
                    <dt className="text-muted-foreground">Kiểm tra xe</dt>
                    <dd>
                        {timestamp(
                            trip.closeCheck?.vehicleCheckedAt,
                            zone,
                            true,
                        )}
                    </dd>
                </div>
            </dl>
            {trip.assignments?.length ? (
                <div className="border-t pt-3 text-sm">
                    <h3 className="font-medium">Xe và tài xế thực tế</h3>
                    <ul className="mt-2 divide-y divide-border">
                        {trip.assignments.map((a) => (
                            <li key={a.id} className="py-3">
                                <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                                    <div>
                                        <dt className="text-muted-foreground">
                                            Xe
                                        </dt>
                                        <dd className="font-medium">
                                            {a.vehicleCode ?? "Chưa có mã xe"}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="text-muted-foreground">
                                            Tài xế
                                        </dt>
                                        <dd>
                                            {a.driverName ??
                                                "Chưa có thông tin tài xế"}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="text-muted-foreground">
                                            Hiệu lực từ
                                        </dt>
                                        <dd className="tabular-nums">
                                            {timestamp(
                                                a.effectiveFrom,
                                                zone,
                                                true,
                                            )}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="text-muted-foreground">
                                            Hiệu lực đến
                                        </dt>
                                        <dd className="tabular-nums">
                                            {a.effectiveTo
                                                ? timestamp(
                                                      a.effectiveTo,
                                                      zone,
                                                      true,
                                                  )
                                                : "Chưa có mốc kết thúc"}
                                        </dd>
                                    </div>
                                </dl>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </section>
    );
}

function Detail({ scope, tripId }: { scope: string; tripId: string }) {
    const params = useSearchParams();
    const router = useRouter();
    const date = params.get("date") ?? "";
    const rawStudent = params.get("studentId") ?? "";
    const studentId = isId(rawStudent) ? rawStudent : undefined;
    const rawPage = Number(params.get("page") ?? 1);
    const page =
        Number.isInteger(rawPage) && rawPage > 0 && rawPage <= 100_000
            ? rawPage
            : 1;
    const back = params.get("back") ?? "";
    const path = resultsPath + "/" + tripId;
    const goto = (id?: string, nextPage = 1) =>
        path + "?" + buildQuery({ date, studentId: id, page: nextPage, back });
    const roster = useSWR(
        isId(tripId) && (!rawStudent || studentId)
            ? ["result-roster", scope, tripId, studentId, page]
            : null,
        () => resultApi.pupils(tripId, { studentId, page }),
        noRetry,
    );
    const summary = useSWR(
        roster.data && !roster.error && isDate(date)
            ? ["result-summary", scope, tripId, date, studentId]
            : null,
        () =>
            resultApi.list({ tripId, studentId, dateFrom: date, dateTo: date }),
        noRetry,
    );
    const trip = summary.error ? undefined : summary.data?.data[0];
    const zone = roster.data?.metadata.schoolTimezone ?? "UTC";
    const denied =
        summary.error instanceof ApiError &&
        [401, 403, 404].includes(summary.error.status);
    const backHref =
        resultsPath + (back ? "?" + new URLSearchParams(back).toString() : "");
    return (
        <ListPage title="Kết quả chuyến">
            <div className="flex flex-wrap gap-2">
                <Button asChild size="sm" variant="outline">
                    <Link href={backHref}>Về tra cứu</Link>
                </Button>
                {studentId && (
                    <Button asChild size="sm" variant="outline">
                        <Link href={goto()}>Toàn bộ học sinh</Link>
                    </Button>
                )}
            </div>
            {!isId(tripId) || (rawStudent && !studentId) ? (
                <p role="alert">Link kết quả chưa hợp lệ.</p>
            ) : roster.error || denied ? (
                <ResultError
                    error={roster.error ?? summary.error}
                    retry={() => {
                        void roster.mutate();
                        void summary.mutate();
                    }}
                />
            ) : !roster.data ? (
                <p role="status">Đang tải kết quả…</p>
            ) : (
                <>
                    {trip ? (
                        <Milestones trip={trip} zone={zone} />
                    ) : summary.isLoading ? (
                        <p role="status">Đang tải tóm tắt chuyến…</p>
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            Chưa có tóm tắt chuyến cho liên kết này.
                        </p>
                    )}
                    {roster.data.data.length === 0 ? (
                        <p
                            role="status"
                            className="py-8 text-center text-muted-foreground"
                        >
                            {trip && !trip.manifestPreparedAt
                                ? "Danh sách học sinh chưa được chuẩn bị."
                                : "Không có học sinh trong kết quả này."}
                        </p>
                    ) : (
                        <>
                            <ResultTable
                                columns={[
                                    "Học sinh",
                                    "Điểm dự kiến",
                                    "Điểm danh",
                                    "Trạng thái",
                                    "Cập nhật",
                                ]}
                            >
                                {roster.data.data.map((row) => (
                                    <tr
                                        key={row.student.id}
                                        className="align-top"
                                    >
                                        <td className="px-4 py-3">
                                            <Link
                                                className="font-medium text-primary underline underline-offset-4"
                                                href={goto(row.student.id)}
                                            >
                                                {row.student.name}
                                            </Link>
                                            <p className="text-xs text-muted-foreground">
                                                {row.student.code}
                                            </p>
                                        </td>
                                        <td className="px-4 py-3">
                                            {row.plan ? (
                                                <div className="flex items-start gap-3">
                                                    <span className="flex items-start gap-1.5">
                                                        <MapPin
                                                            aria-hidden="true"
                                                            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                                        />
                                                        {row.plan.stop.name ??
                                                            "Chưa có tên điểm"}
                                                    </span>
                                                    {row.plan.stop
                                                        .plannedAt && (
                                                        <time
                                                            dateTime={
                                                                row.plan.stop
                                                                    .plannedAt
                                                            }
                                                            className="flex items-start gap-1.5 whitespace-nowrap tabular-nums text-muted-foreground"
                                                        >
                                                            <Clock
                                                                aria-hidden="true"
                                                                className="mt-0.5 size-4 shrink-0"
                                                            />
                                                            <span className="sr-only">
                                                                Giờ tại
                                                                điểm{" "}
                                                            </span>
                                                            {timestamp(
                                                                row.plan.stop
                                                                    .plannedAt,
                                                                zone,
                                                            )}
                                                        </time>
                                                    )}
                                                </div>
                                            ) : (
                                                "Không có phân bổ"
                                            )}
                                        </td>
                                        <td className="px-4 py-3">
                                            <AttendanceBadge
                                                status={row.attendanceStatus}
                                            />
                                            {row.hasOutsideManifestObservation && (
                                                <p className="text-xs text-muted-foreground">
                                                    Từng ghi ngoài danh sách
                                                </p>
                                            )}
                                        </td>
                                        <td className="px-4 py-3">
                                            <DispositionBadge
                                                status={row.disposition}
                                            />
                                        </td>
                                        <td className="px-4 py-3 tabular-nums">
                                            {timestamp(
                                                row.updatedAt,
                                                zone,
                                                true,
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </ResultTable>
                            {studentId && roster.data.data[0] && (
                                <PupilJournal
                                    pupil={roster.data.data[0]}
                                    zone={zone}
                                />
                            )}
                            {!studentId && (
                                <ResultPagination
                                    metadata={roster.data.metadata}
                                    onPageChange={(next) =>
                                        router.push(goto(undefined, next))
                                    }
                                />
                            )}
                        </>
                    )}
                </>
            )}
        </ListPage>
    );
}

export function TripResultsDetailPage({ tripId }: { tripId: string }) {
    return (
        <ScopedResultPage>
            {(scope) => <Detail scope={scope} tripId={tripId} />}
        </ScopedResultPage>
    );
}
