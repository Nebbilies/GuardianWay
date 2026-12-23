"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, MapPin } from "lucide-react";
import useSWR, { useSWRConfig } from "swr";
import { ErrorNotice } from "@/components/error-notice";
import { ListPage } from "@/components/custom/list-page";
import { Button } from "@/components/ui/button";
import { tripApi } from "@/modules/operations/trips/contracts";
import { getSchoolContext } from "@/modules/system/schools/contracts";
import { formatInstant, formatServiceDate } from "../late-absence/presentation";
import { stopChangeApi } from "./contracts";
import { approvalInput, reviewNoteSchema, type ApprovalMode } from "./decision";
import {
    blockingMessage,
    decisionError,
    DecisionStatus,
    directionLabels,
    queuePath,
    tripLabels,
} from "./presentation";

type Mode = ApprovalMode | "reject";

function Point({
    label,
    point,
}: {
    label: string;
    point: { name: string; address: string } | null;
}) {
    return (
        <div className="min-w-0">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-1 flex items-start gap-2">
                <MapPin
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0 wrap-anywhere">
                    <p className="font-semibold">
                        {point?.name ?? "Chưa xác định"}
                    </p>
                    {point?.address && (
                        <p className="text-sm text-muted-foreground">
                            {point.address}
                        </p>
                    )}
                </div>
            </dd>
        </div>
    );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-1 wrap-anywhere">{children}</dd>
        </div>
    );
}

const fieldStyle =
    "min-h-10 w-full rounded-md border bg-card px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring";

export function StopChangeDetail({
    id,
    queueQuery,
}: {
    id: string;
    queueQuery: string;
}) {
    const query = useSWR(["stop-change-detail", id], () =>
        stopChangeApi.get(id),
    );
    const school = useSWR("school-context", getSchoolContext);
    const { mutate } = useSWRConfig();
    const [mode, setMode] = useState<Mode | "">("");
    const [choice, setChoice] = useState("");
    const [time, setTime] = useState("");
    const [note, setNote] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const [reviewed, setReviewed] = useState("");
    const row = query.data;
    const context = row?.coordinator;
    const trip = context?.trip;
    const timezone = school.data?.timezone;
    const route = useSWR(
        mode === "insert" && trip && context.canApprove
            ? ["stop-change-insertion-route", trip.id, trip.dataVersion]
            : null,
        ([, id]) => tripApi.get(id),
    );
    const stops = route.data?.stops;
    const routeMatches =
        !!route.data && route.data.dataVersion === trip?.dataVersion;
    const snapshot = JSON.stringify([
        row?.status,
        trip?.id,
        trip?.dataVersion,
        context?.blockingReason,
        context?.candidateTrips.map((item) => [
            item.id,
            item.dataVersion,
            item.hasCapacity,
        ]),
    ]);
    const stale = Boolean(mode && reviewed !== snapshot);
    const pending = row?.status === "PENDING";
    const target = context?.candidateTrips.find((item) => item.id === choice);
    const approvalReady =
        context?.canApprove &&
        trip &&
        ((mode === "existing" && context.stopAlreadyOnTrip) ||
            (mode === "transfer" && target?.hasCapacity) ||
            (mode === "insert" && routeMatches && timezone && choice && time));
    const canSend =
        pending &&
        mode &&
        !stale &&
        !busy &&
        !query.error &&
        reviewNoteSchema.safeParse(note).success &&
        (mode === "reject" || approvalReady);

    function pickMode(value: Mode | "") {
        setMode(value);
        setChoice("");
        setTime("");
        setMessage("");
        setReviewed(snapshot);
    }

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (!row || !canSend || !mode || inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setMessage("");
        try {
            const result =
                mode === "reject"
                    ? await stopChangeApi.reject(
                          row.id,
                          reviewNoteSchema.parse(note),
                      )
                    : await stopChangeApi.approve(
                          row.id,
                          approvalInput(
                              mode,
                              {
                                  reviewNote: note,
                                  expectedTripDataVersion: trip!.dataVersion,
                              },
                              row.serviceDate,
                              timezone ?? "",
                              choice,
                              time,
                              target?.dataVersion,
                          ),
                      );
            await query.mutate(result, { revalidate: false });
            await mutate(
                (key) => Array.isArray(key) && key[0] === "stop-change-queue",
            );
            pickMode("");
            setNote("");
        } catch (error) {
            setMessage(decisionError(error));
            setMode("");
            await query.mutate().catch(() => undefined);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    return (
        <ListPage
            title="Xét duyệt đổi điểm"
            actions={
                <Button variant="outline" asChild>
                    <Link
                        href={queuePath + (queueQuery ? "?" + queueQuery : "")}
                    >
                        <ArrowLeft aria-hidden="true" /> Danh sách yêu cầu
                    </Link>
                </Button>
            }
        >
            {query.error && (
                <div className="space-y-2">
                    <ErrorNotice error={query.error} />
                    <Button
                        variant="outline"
                        onClick={() => void query.mutate()}
                    >
                        Tải lại yêu cầu
                    </Button>
                </div>
            )}
            {query.isLoading && <p role="status">Đang tải yêu cầu…</p>}
            {row && context && (
                <>
                    <section className="space-y-4 rounded-lg border bg-card p-4 text-card-foreground sm:p-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <h2 className="text-2xl font-semibold">
                                    {row.student.name}
                                </h2>
                                <p className="mt-1 text-sm text-muted-foreground">
                                    {row.student.code}
                                </p>
                            </div>
                            <DecisionStatus status={row.status} />
                        </div>
                        <dl className="grid gap-4 sm:grid-cols-3">
                            <Field label="Ngày phục vụ">
                                {formatServiceDate(row.serviceDate)}
                            </Field>
                            <Field label="Chiều chuyến">
                                {directionLabels[row.direction]}
                            </Field>
                            <Field label="Chuyến">
                                {trip ? (
                                    <>
                                        {trip.routeCode}{" "}
                                        <span className="block text-sm text-muted-foreground">
                                            {tripLabels[trip.status]}
                                        </span>
                                    </>
                                ) : (
                                    "Chưa xác định"
                                )}
                            </Field>
                        </dl>
                        <dl className="grid gap-4 rounded-md border bg-muted/60 p-3 sm:grid-cols-2 sm:p-4">
                            <Point
                                label="Điểm đang áp dụng trên chuyến"
                                point={context.currentStop}
                            />
                            <Point
                                label="Điểm xin đổi"
                                point={row.requestedStop}
                            />
                        </dl>
                        {context.currentStop?.id !== row.fromStop.id && (
                            <p className="text-sm text-muted-foreground">
                                Điểm lúc gửi: {row.fromStop.name}
                            </p>
                        )}
                        <dl className="grid gap-4 text-sm sm:grid-cols-2">
                            <Field label="Người gửi">
                                {context.submittedBy.displayName}
                                {timezone && (
                                    <span className="block text-muted-foreground">
                                        {formatInstant(
                                            row.submittedAt,
                                            timezone,
                                        )}
                                    </span>
                                )}
                            </Field>
                            <Field label="Lý do xin đổi">
                                {row.reason ?? "Chưa nêu lý do"}
                            </Field>
                            {row.reviewedAt && (
                                <Field label="Người xử lý">
                                    {context.reviewedBy?.displayName}
                                    {timezone && (
                                        <span className="block text-muted-foreground">
                                            {formatInstant(
                                                row.reviewedAt,
                                                timezone,
                                            )}
                                        </span>
                                    )}
                                </Field>
                            )}
                            {row.reviewNote && (
                                <Field label="Ghi chú xử lý">
                                    {row.reviewNote}
                                </Field>
                            )}
                        </dl>
                        {row.appliedAt && (
                            <p
                                className="text-sm text-emerald-800 dark:text-emerald-200"
                                role="status"
                            >
                                Đã áp dụng đổi điểm
                                {timezone
                                    ? " lúc " +
                                      formatInstant(row.appliedAt, timezone)
                                    : ""}
                                .
                            </p>
                        )}
                    </section>
                    {message && (
                        <p
                            className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
                            role="alert"
                        >
                            {message}
                        </p>
                    )}
                    {pending && (
                        <form
                            onSubmit={submit}
                            className="space-y-4 rounded-lg border bg-card p-4 text-card-foreground sm:p-5"
                        >
                            <h2 className="text-lg font-semibold">
                                Quyết định
                            </h2>
                            {!context.canApprove && (
                                <p className="flex items-start gap-2 text-sm text-amber-900 dark:text-amber-200">
                                    <AlertTriangle
                                        aria-hidden="true"
                                        className="mt-0.5 size-4 shrink-0"
                                    />
                                    {blockingMessage(context.blockingReason)}
                                </p>
                            )}
                            {stale && (
                                <p role="status">
                                    Dữ liệu đã đổi. Chọn lại phương án sau khi
                                    xem thông tin mới.
                                </p>
                            )}
                            <fieldset
                                disabled={busy || Boolean(query.error)}
                                className="grid min-w-0 gap-4 md:max-w-2xl"
                            >
                                <label className="grid gap-1 text-sm font-medium">
                                    Phương án
                                    <select
                                        className={fieldStyle}
                                        value={mode}
                                        onChange={(event) =>
                                            pickMode(
                                                event.target.value as Mode | "",
                                            )
                                        }
                                        required
                                    >
                                        <option value="">Chọn phương án</option>
                                        {context.canApprove && (
                                            <>
                                                {context.stopAlreadyOnTrip && (
                                                    <option value="existing">
                                                        Dùng điểm đã có trên
                                                        chuyến
                                                    </option>
                                                )}
                                                {!context.stopAlreadyOnTrip && (
                                                    <option value="insert">
                                                        Chèn điểm vào chuyến
                                                    </option>
                                                )}
                                                {!!context.candidateTrips
                                                    .length && (
                                                    <option value="transfer">
                                                        Chuyển sang chuyến khác
                                                    </option>
                                                )}
                                            </>
                                        )}
                                        <option value="reject">
                                            Từ chối yêu cầu
                                        </option>
                                    </select>
                                </label>
                                {stale && (
                                    <Button
                                        type="button"
                                        variant="outline"
                                        onClick={() => pickMode("")}
                                    >
                                        Chọn lại phương án
                                    </Button>
                                )}
                                {mode === "transfer" && (
                                    <label className="grid gap-1 text-sm font-medium">
                                        Chuyến nhận
                                        <select
                                            className={fieldStyle}
                                            value={choice}
                                            onChange={(event) =>
                                                setChoice(event.target.value)
                                            }
                                            required
                                        >
                                            <option value="">
                                                Chọn chuyến nhận
                                            </option>
                                            {context.candidateTrips.map(
                                                (item) => (
                                                    <option
                                                        key={item.id}
                                                        value={item.id}
                                                        disabled={
                                                            !item.hasCapacity
                                                        }
                                                    >
                                                        {item.routeCode} —{" "}
                                                        {item.routeLabel},{" "}
                                                        {timezone
                                                            ? formatInstant(
                                                                  item.plannedAt,
                                                                  timezone,
                                                              ) + ", "
                                                            : ""}
                                                        {item.hasCapacity
                                                            ? `${item.currentPassengerCount}/${item.effectiveCapacity} ghế đã xếp`
                                                            : "Hết chỗ"}
                                                    </option>
                                                ),
                                            )}
                                        </select>
                                    </label>
                                )}
                                {mode === "insert" && (
                                    <section className="space-y-3 border-y py-3">
                                        <h3 className="font-medium">
                                            Thứ tự điểm trên chuyến
                                        </h3>
                                        {(route.isLoading ||
                                            school.isLoading) && (
                                            <p role="status">
                                                Đang tải lịch trình…
                                            </p>
                                        )}
                                        {(route.error || school.error) && (
                                            <div className="space-y-2">
                                                <ErrorNotice
                                                    error={
                                                        route.error ??
                                                        school.error
                                                    }
                                                />
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    onClick={() => {
                                                        void route.mutate();
                                                        void school.mutate();
                                                    }}
                                                >
                                                    Tải lại lịch trình
                                                </Button>
                                            </div>
                                        )}
                                        {route.data && !routeMatches && (
                                            <p role="status">
                                                Lịch trình vừa đổi. Tải lại yêu
                                                cầu trước khi duyệt.{" "}
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    onClick={() =>
                                                        void query.mutate()
                                                    }
                                                >
                                                    Tải lại yêu cầu
                                                </Button>
                                            </p>
                                        )}
                                        {routeMatches && timezone && stops && (
                                            <>
                                                <ol className="divide-y border-t">
                                                    {stops.map((point) => (
                                                        <li
                                                            key={point.id}
                                                            className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2 text-sm"
                                                        >
                                                            <span>
                                                                {
                                                                    point.sequenceNo
                                                                }
                                                                .{" "}
                                                                {
                                                                    point
                                                                        .stopSnapshot
                                                                        .name
                                                                }
                                                                {point
                                                                    .stopSnapshot
                                                                    .kind ===
                                                                "SCHOOL"
                                                                    ? " (Trường)"
                                                                    : ""}
                                                            </span>
                                                            <span className="text-muted-foreground tabular-nums">
                                                                {formatInstant(
                                                                    point.plannedAt,
                                                                    timezone,
                                                                )}
                                                            </span>
                                                        </li>
                                                    ))}
                                                </ol>
                                                <label className="grid gap-1 text-sm font-medium">
                                                    Vị trí chèn
                                                    <select
                                                        className={fieldStyle}
                                                        value={choice}
                                                        onChange={(event) =>
                                                            setChoice(
                                                                event.target
                                                                    .value,
                                                            )
                                                        }
                                                        required
                                                    >
                                                        <option value="">
                                                            Chọn vị trí
                                                        </option>
                                                        {stops
                                                            .filter(
                                                                (point) =>
                                                                    row.direction ===
                                                                        "PICKUP" ||
                                                                    point
                                                                        .stopSnapshot
                                                                        .kind !==
                                                                        "SCHOOL",
                                                            )
                                                            .map((point) => (
                                                                <option
                                                                    key={
                                                                        point.id
                                                                    }
                                                                    value={
                                                                        point.sequenceNo
                                                                    }
                                                                >
                                                                    Trước{" "}
                                                                    {
                                                                        point
                                                                            .stopSnapshot
                                                                            .name
                                                                    }
                                                                </option>
                                                            ))}
                                                        {row.direction ===
                                                            "DROPOFF" && (
                                                            <option
                                                                value={
                                                                    stops.length +
                                                                    1
                                                                }
                                                            >
                                                                Sau điểm cuối
                                                            </option>
                                                        )}
                                                    </select>
                                                </label>
                                                <label className="grid gap-1 text-sm font-medium">
                                                    Giờ ghé theo giờ trường
                                                    <input
                                                        type="time"
                                                        className={fieldStyle}
                                                        value={time}
                                                        required
                                                        onChange={(event) =>
                                                            setTime(
                                                                event.target
                                                                    .value,
                                                            )
                                                        }
                                                    />
                                                </label>
                                            </>
                                        )}
                                    </section>
                                )}
                                <label className="grid gap-1 text-sm font-medium">
                                    Ghi chú xử lý
                                    <textarea
                                        className={fieldStyle}
                                        value={note}
                                        onChange={(event) =>
                                            setNote(event.target.value)
                                        }
                                        required
                                        rows={3}
                                        maxLength={1000}
                                    />
                                </label>
                                <Button
                                    className="w-fit"
                                    variant={
                                        mode === "reject"
                                            ? "destructive"
                                            : "default"
                                    }
                                    disabled={!canSend}
                                >
                                    {busy
                                        ? "Đang lưu…"
                                        : mode === "reject"
                                          ? "Xác nhận từ chối"
                                          : "Duyệt đổi điểm"}
                                </Button>
                            </fieldset>
                        </form>
                    )}
                </>
            )}
        </ListPage>
    );
}
