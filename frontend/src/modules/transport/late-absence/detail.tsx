"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import {
    AlertTriangle,
    ArrowLeft,
    BusFront,
    CheckCircle2,
    ClipboardCheck,
    MapPin,
    UserRound,
} from "lucide-react";
import useSWR from "swr";
import { ErrorNotice } from "@/components/error-notice";
import { ListPage } from "@/components/custom/list-page";
import { Button } from "@/components/ui/button";
import { lateAbsenceApi } from "./contracts";
import { lateAbsenceListPath } from "./paths";
import {
    AttendanceLabel,
    BlockingReason,
    DecisionHelp,
    DirectionLabel,
    formatInstant,
    formatServiceDate,
    LateAbsenceStatusBadge,
    ServiceMilestoneLabel,
} from "./presentation";
import {
    ApproveLateAbsenceDialog,
    ClarifyLateAbsenceDialog,
    RejectLateAbsenceDialog,
} from "./dialogs";

type DialogKind = "approve" | "reject" | "clarify";

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 break-words text-sm font-semibold">
                {children}
            </dd>
        </div>
    );
}

function Section({
    title,
    icon,
    children,
}: {
    title: string;
    icon: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="space-y-3 border-t pt-4" aria-labelledby={title}>
            <h2
                id={title}
                className="flex items-center gap-2 text-base font-semibold"
            >
                {icon}
                {title}
            </h2>
            {children}
        </section>
    );
}

export function LateAbsenceDetail({ id }: { id: string }) {
    const query = useSWR(["late-absence-detail", id], () =>
        lateAbsenceApi.get(id),
    );
    const [dialog, setDialog] = useState<{
        kind: DialogKind;
        reviewedVersion: string;
    } | null>(null);
    const [actionError, setActionError] = useState<unknown>(null);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const request = query.data;
    const context = request?.context;
    const canDecide =
        request?.status === "PENDING_COORDINATOR" ||
        request?.status === "NEEDS_CLARIFICATION";
    const reviewedVersion = JSON.stringify([
        request?.id,
        request?.status,
        request?.processedAt,
        context?.trip?.id,
        context?.trip?.dataVersion,
        context?.requiredServiceMilestone,
        context?.blockingReason,
    ]);
    const stale = dialog !== null && dialog.reviewedVersion !== reviewedVersion;
    const canApprove = Boolean(
        canDecide &&
        context?.canApprove &&
        context.trip &&
        context.requiredServiceMilestone,
    );

    function openDialog(kind: DialogKind) {
        setActionError(null);
        setDialog({ kind, reviewedVersion });
    }

    async function mutateDecision(kind: "reject" | "clarify", note: string) {
        if (!request || !canDecide || stale || inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setActionError(null);
        try {
            const body = {
                resolutionNote: note,
                expectedProcessedAt: request.processedAt,
            };
            const result =
                kind === "reject"
                    ? await lateAbsenceApi.reject(request.id, body)
                    : await lateAbsenceApi.clarify(request.id, body);
            await query.mutate(result, { revalidate: false });
            setDialog(null);
        } catch (error) {
            setActionError(error);
            await query.mutate();
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    async function approve(note: string) {
        if (
            !request ||
            !canApprove ||
            stale ||
            !context?.trip ||
            !context.requiredServiceMilestone
        )
            return;
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setActionError(null);
        try {
            const result = await lateAbsenceApi.approve(request.id, {
                resolutionNote: note,
                expectedProcessedAt: request.processedAt,
                expectedTripDataVersion: context.trip.dataVersion,
                verification: {
                    notBoarded: true,
                    serviceMilestone: context.requiredServiceMilestone,
                },
            });
            await query.mutate(result, { revalidate: false });
            setDialog(null);
        } catch (error) {
            setActionError(error);
            await query.mutate();
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    if (query.error && !request)
        return (
            <ListPage title="Báo nghỉ muộn">
                <ErrorNotice error={query.error} />
                <Button variant="outline" onClick={() => void query.mutate()}>
                    Thử lại
                </Button>
            </ListPage>
        );
    if (!request)
        return (
            <ListPage title="Báo nghỉ muộn">
                <p role="status">Đang tải yêu cầu…</p>
            </ListPage>
        );

    const trip = context?.trip;
    return (
        <ListPage title="Báo nghỉ muộn">
            <div className="space-y-5">
                <Button variant="ghost" size="sm" className="px-1" asChild>
                    <Link href={lateAbsenceListPath}>
                        <ArrowLeft aria-hidden="true" />
                        Hàng chờ báo nghỉ
                    </Link>
                </Button>
                <header className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                        <p className="text-sm text-muted-foreground">
                            {formatServiceDate(request.serviceDate)} ·{" "}
                            <DirectionLabel direction={request.direction} />
                        </p>
                        <h1 className="mt-1 break-words text-3xl font-bold">
                            {context?.student.fullName ?? request.studentId}
                        </h1>
                        <p className="mt-1 text-sm text-muted-foreground">
                            Mã học sinh {context?.student.code ?? "—"}
                        </p>
                    </div>
                    <LateAbsenceStatusBadge status={request.status} />
                </header>

                <div className="grid gap-4 rounded-lg border bg-card p-4 sm:grid-cols-2 xl:grid-cols-4">
                    <Field label="Gửi lúc">
                        {formatInstant(
                            request.submittedAt,
                            request.relatedTrip?.timezone,
                        )}
                    </Field>
                    <Field label="Chuyến">
                        {trip
                            ? formatServiceDate(trip.serviceDate) +
                              " · " +
                              (trip.direction === "PICKUP" ? "Đón" : "Trả")
                            : "—"}
                    </Field>
                    <Field label="Trạng thái chuyến">
                        {trip?.status ?? "—"}
                    </Field>
                    <Field label="Điểm dự kiến">
                        {context?.passenger?.stopName ?? "Chưa có điểm"}
                    </Field>
                </div>

                <Section
                    title="Căn cứ xử lý"
                    icon={<ClipboardCheck className="size-4" />}
                >
                    {context ? (
                        <>
                            <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                                <Field label="Tình trạng điểm danh">
                                    {AttendanceLabel({
                                        status: context.attendance.status,
                                    })}
                                </Field>
                                <Field label="Lượt điểm danh khác chuyến">
                                    {context.attendance.hasOtherTripAttendance
                                        ? context.attendance.otherTripIds
                                              .length + " chuyến"
                                        : "Không có"}
                                </Field>
                                <Field label="Mốc phục vụ">
                                    {context.requiredServiceMilestone
                                        ? ServiceMilestoneLabel({
                                              milestone:
                                                  context.requiredServiceMilestone,
                                          })
                                        : "Không áp dụng"}
                                </Field>
                                <Field label="Xác minh">
                                    {context.hasResolution
                                        ? "Có hồ sơ đối soát"
                                        : "Chưa có hồ sơ đối soát"}
                                </Field>
                            </dl>
                            <BlockingReason reason={context.blockingReason} />
                            <DecisionHelp
                                milestone={context.requiredServiceMilestone}
                            />
                            {context.attendance.movements.length > 0 && (
                                <ul className="space-y-2 text-sm">
                                    {context.attendance.movements.map(
                                        (movement) => (
                                            <li
                                                key={
                                                    movement.kind +
                                                    movement.occurredAt
                                                }
                                                className="flex items-center gap-2 text-muted-foreground"
                                            >
                                                <CheckCircle2
                                                    aria-hidden="true"
                                                    className="size-4 text-primary"
                                                />
                                                <span>
                                                    {movement.kind === "BOARD"
                                                        ? "Lên xe"
                                                        : "Xuống xe"}{" "}
                                                    {formatInstant(
                                                        movement.occurredAt,
                                                        request.relatedTrip
                                                            ?.timezone,
                                                    )}
                                                </span>
                                            </li>
                                        ),
                                    )}
                                </ul>
                            )}
                        </>
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            Chưa tải được căn cứ xử lý.
                        </p>
                    )}
                </Section>

                <Section
                    title="Thông tin chuyến"
                    icon={<BusFront className="size-4" />}
                >
                    <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                        <Field label="Học sinh">
                            <span className="flex items-center gap-2">
                                <UserRound
                                    aria-hidden="true"
                                    className="size-4 text-muted-foreground"
                                />
                                {context?.student.fullName ?? "—"}
                            </span>
                        </Field>
                        <Field label="Điểm dự kiến">
                            <span className="flex items-center gap-2">
                                <MapPin
                                    aria-hidden="true"
                                    className="size-4 text-muted-foreground"
                                />
                                {context?.passenger?.stopName ?? "—"}
                            </span>
                        </Field>
                        <Field label="Bắt đầu chuyến">
                            {trip?.startedAt
                                ? formatInstant(
                                      trip.startedAt,
                                      request.relatedTrip?.timezone,
                                  )
                                : "Chưa bắt đầu"}
                        </Field>
                        <Field label="Cập nhật xử lý">
                            {request.processedAt
                                ? formatInstant(
                                      request.processedAt,
                                      request.relatedTrip?.timezone,
                                  )
                                : "Chưa xử lý"}
                        </Field>
                    </dl>
                </Section>

                <dl className="rounded-md bg-muted px-3 py-2">
                    <Field label="Lý do phụ huynh gửi">
                        <span className="whitespace-pre-wrap">
                            {request.reason?.trim() ||
                                "Không có lý do kèm theo."}
                        </span>
                    </Field>
                </dl>

                {request.resolutionNote && (
                    <p className="rounded-md bg-muted px-3 py-2 text-sm">
                        <span className="font-semibold">Căn cứ đã lưu</span>{" "}
                        {request.resolutionNote}
                    </p>
                )}

                {canDecide && (
                    <div className="flex flex-wrap gap-2 border-t pt-4">
                        <Button
                            type="button"
                            disabled={!canApprove || busy}
                            onClick={() => openDialog("approve")}
                        >
                            <ClipboardCheck aria-hidden="true" />
                            Duyệt
                        </Button>
                        <Button
                            type="button"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => openDialog("reject")}
                        >
                            Từ chối
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            disabled={busy}
                            onClick={() => openDialog("clarify")}
                        >
                            Cần làm rõ
                        </Button>
                        {!canApprove && (
                            <p className="flex items-center gap-2 text-sm text-muted-foreground">
                                <AlertTriangle
                                    aria-hidden="true"
                                    className="size-4"
                                />
                                Đã có căn cứ chặn duyệt
                            </p>
                        )}
                    </div>
                )}

                {actionError ? (
                    <div className="rounded-md bg-destructive/10 px-3 py-2">
                        <ErrorNotice error={actionError} />
                    </div>
                ) : null}
            </div>

            {dialog?.kind === "approve" && (
                <ApproveLateAbsenceDialog
                    request={request}
                    busy={busy}
                    stale={stale}
                    canApprove={canApprove}
                    error={
                        actionError ? <ErrorNotice error={actionError} /> : null
                    }
                    onConfirm={approve}
                    onClose={() => !busy && setDialog(null)}
                />
            )}
            {dialog?.kind === "reject" && (
                <RejectLateAbsenceDialog
                    request={request}
                    busy={busy}
                    stale={stale}
                    error={
                        actionError ? <ErrorNotice error={actionError} /> : null
                    }
                    onConfirm={(note) => void mutateDecision("reject", note)}
                    onClose={() => !busy && setDialog(null)}
                />
            )}
            {dialog?.kind === "clarify" && (
                <ClarifyLateAbsenceDialog
                    request={request}
                    busy={busy}
                    stale={stale}
                    error={
                        actionError ? <ErrorNotice error={actionError} /> : null
                    }
                    onConfirm={(note) => void mutateDecision("clarify", note)}
                    onClose={() => !busy && setDialog(null)}
                />
            )}
        </ListPage>
    );
}
