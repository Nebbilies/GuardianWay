"use client";

import { useState, type ReactNode } from "react";
import { CheckCircle2, MessageCircleQuestion, XCircle } from "lucide-react";
import { FormDialog } from "@/components/custom/form-dialog";
import { CheckField } from "@/components/custom/check-field";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { LateAbsence } from "./contracts";
import { BlockingReason, ServiceMilestoneLabel } from "./presentation";

function StaleDecisionNotice() {
    return (
        <p role="alert" className="rounded-md bg-muted px-3 py-2 text-sm">
            Dữ liệu xử lý đã thay đổi. Đóng hộp thoại và xem lại yêu cầu trước
            khi quyết định.
        </p>
    );
}

function Actions({
    children,
    onClose,
    busy,
}: {
    children: ReactNode;
    onClose: () => void;
    busy: boolean;
}) {
    return (
        <div className="gw-form-actions">
            <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={busy}
            >
                Hủy
            </Button>
            {children}
        </div>
    );
}

export function ApproveLateAbsenceDialog({
    request,
    busy,
    stale,
    canApprove,
    error,
    onConfirm,
    onClose,
}: {
    request: LateAbsence;
    busy: boolean;
    stale: boolean;
    canApprove: boolean;
    error: ReactNode;
    onConfirm: (note: string) => void;
    onClose: () => void;
}) {
    const [note, setNote] = useState("");
    const [confirmed, setConfirmed] = useState(false);
    const milestone = request.context?.requiredServiceMilestone;
    const canConfirm = canApprove && !stale;
    const canSubmit = !busy && canConfirm && confirmed && Boolean(note.trim());
    return (
        <FormDialog
            isOpen
            title="Duyệt báo nghỉ muộn"
            description="Lưu quyết định vào lịch sử chuyến và thông báo người liên quan."
            onClose={onClose}
            size="md"
            busy={busy}
        >
            <form
                className="gw-form"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (canSubmit) onConfirm(note);
                }}
            >
                <div className="gw-form-fields">
                    <div className="rounded-md bg-muted px-3 py-2 text-sm">
                        <p className="font-semibold">
                            {request.context?.student.fullName}
                        </p>
                        <p className="text-muted-foreground">
                            {request.context?.student.code}
                        </p>
                    </div>
                    <label className="flex items-start gap-2 text-sm">
                        <CheckField
                            checked={canConfirm && confirmed}
                            onCheckedChange={(value) =>
                                setConfirmed(value === true)
                            }
                            disabled={busy || !canConfirm}
                            aria-label="Xác nhận học sinh chưa lên xe"
                        />
                        <span>
                            Tôi đã xác minh học sinh chưa lên xe và{" "}
                            {milestone
                                ? ServiceMilestoneLabel({
                                      milestone,
                                  }).toLowerCase()
                                : "chưa qua mốc phục vụ"}
                            .
                        </span>
                    </label>
                    <div className="grid gap-2">
                        <Label htmlFor="late-absence-approve-note">
                            Căn cứ xử lý
                            <span
                                aria-hidden="true"
                                className="text-destructive"
                            >
                                {" "}
                                *
                            </span>
                        </Label>
                        <Textarea
                            id="late-absence-approve-note"
                            value={note}
                            onChange={(event) => setNote(event.target.value)}
                            maxLength={1000}
                            required
                            disabled={busy}
                            placeholder="Ghi căn cứ đã đối chiếu với phụ huynh hoặc tài xế"
                        />
                    </div>
                    {stale && <StaleDecisionNotice />}
                    {!canApprove && (
                        <BlockingReason
                            reason={
                                request.context?.blockingReason ??
                                "APPROVAL_UNAVAILABLE"
                            }
                        />
                    )}
                    {error}
                </div>
                <Actions onClose={onClose} busy={busy}>
                    <Button type="submit" disabled={!canSubmit}>
                        <CheckCircle2 aria-hidden="true" />
                        {busy ? "Đang lưu…" : "Xác nhận duyệt"}
                    </Button>
                </Actions>
            </form>
        </FormDialog>
    );
}

function DecisionDialog({
    request,
    title,
    description,
    buttonLabel,
    icon,
    variant,
    busy,
    stale,
    error,
    onConfirm,
    onClose,
}: {
    request: LateAbsence;
    title: string;
    description: string;
    buttonLabel: string;
    icon: ReactNode;
    variant: "default" | "destructive";
    busy: boolean;
    stale: boolean;
    error: ReactNode;
    onConfirm: (note: string) => void;
    onClose: () => void;
}) {
    const [note, setNote] = useState("");
    const canSubmit = !busy && !stale && Boolean(note.trim());
    return (
        <FormDialog
            isOpen
            title={title}
            description={description}
            onClose={onClose}
            size="sm"
            busy={busy}
        >
            <form
                className="gw-form"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (canSubmit) onConfirm(note);
                }}
            >
                <div className="gw-form-fields">
                    <div className="text-sm">
                        <p className="font-semibold">
                            {request.context?.student.fullName}
                        </p>
                        <p className="text-muted-foreground">
                            {request.context?.student.code}
                        </p>
                    </div>
                    <div className="grid gap-2">
                        <Label htmlFor="late-absence-decision-note">
                            Căn cứ xử lý
                            <span
                                aria-hidden="true"
                                className="text-destructive"
                            >
                                {" "}
                                *
                            </span>
                        </Label>
                        <Textarea
                            id="late-absence-decision-note"
                            value={note}
                            onChange={(event) => setNote(event.target.value)}
                            maxLength={1000}
                            required
                            disabled={busy}
                        />
                    </div>
                    {stale && <StaleDecisionNotice />}
                    {error}
                </div>
                <Actions onClose={onClose} busy={busy}>
                    <Button
                        type="submit"
                        variant={variant}
                        disabled={!canSubmit}
                    >
                        {icon}
                        {busy ? "Đang lưu…" : buttonLabel}
                    </Button>
                </Actions>
            </form>
        </FormDialog>
    );
}

type DecisionProps = Omit<
    React.ComponentProps<typeof DecisionDialog>,
    "title" | "description" | "buttonLabel" | "icon" | "variant"
>;

export function RejectLateAbsenceDialog(props: DecisionProps) {
    return (
        <DecisionDialog
            {...props}
            title="Từ chối báo nghỉ muộn"
            description="Ghi rõ lý do để phụ huynh và lịch sử chuyến có căn cứ."
            buttonLabel="Xác nhận từ chối"
            icon={<XCircle aria-hidden="true" />}
            variant="destructive"
        />
    );
}

export function ClarifyLateAbsenceDialog(props: DecisionProps) {
    return (
        <DecisionDialog
            {...props}
            title="Yêu cầu làm rõ"
            description="Giữ yêu cầu trong hàng chờ và ghi lại căn cứ cần xác minh."
            buttonLabel="Cần làm rõ"
            icon={<MessageCircleQuestion aria-hidden="true" />}
            variant="default"
        />
    );
}
