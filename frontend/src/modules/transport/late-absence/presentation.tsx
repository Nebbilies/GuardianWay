import {
    AlertTriangle,
    CheckCircle2,
    CircleHelp,
    Clock3,
    MessageCircleQuestion,
    XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { LateAbsenceStatus, ServiceMilestone } from "./contracts";

const statusMeta: Record<
    LateAbsenceStatus,
    { label: string; className: string; Icon: typeof CheckCircle2 }
> = {
    APPLIED: {
        label: "Đã áp dụng",
        className:
            "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
        Icon: CheckCircle2,
    },
    PENDING_COORDINATOR: {
        label: "Chờ điều phối",
        className:
            "bg-amber-500/12 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400",
        Icon: Clock3,
    },
    NEEDS_CLARIFICATION: {
        label: "Cần làm rõ",
        className:
            "bg-sky-500/10 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400",
        Icon: MessageCircleQuestion,
    },
    REJECTED: {
        label: "Đã từ chối",
        className:
            "bg-red-500/10 text-red-700 dark:bg-red-500/15 dark:text-red-400",
        Icon: XCircle,
    },
};

export function LateAbsenceStatusBadge({
    status,
}: {
    status: LateAbsenceStatus;
}) {
    const { label, className, Icon } = statusMeta[status];
    return (
        <Badge className={"gap-1 " + className}>
            <Icon aria-hidden="true" className="size-3.5" />
            {label}
        </Badge>
    );
}

export function DirectionLabel({
    direction,
}: {
    direction: "PICKUP" | "DROPOFF";
}) {
    return direction === "PICKUP" ? "Chiều đón" : "Chiều trả";
}

export function AttendanceLabel({
    status,
}: {
    status: "NOT_BOARDED" | "ON_BOARD" | "ALIGHTED" | "REVIEW_REQUIRED";
}) {
    return {
        NOT_BOARDED: "Chưa lên xe",
        ON_BOARD: "Đang trên xe",
        ALIGHTED: "Đã xuống xe",
        REVIEW_REQUIRED: "Cần đối soát",
    }[status];
}

export function ServiceMilestoneLabel({
    milestone,
}: {
    milestone: ServiceMilestone;
}) {
    return milestone === "BEFORE_PICKUP_STOP"
        ? "Xe chưa qua điểm đón"
        : "Xe chưa rời trường";
}

export function BlockingReason({ reason }: { reason: string | null }) {
    if (!reason) return null;
    const labels: Record<string, string> = {
        ABSENCE_STUDENT_HAS_ATTENDANCE:
            "Đã có điểm danh thực tế cho học sinh này.",
        ABSENCE_SERVICE_MILESTONE_PASSED: "Xe đã qua mốc phục vụ.",
        ABSENCE_TRIP_NOT_OPEN: "Chuyến không còn ở trạng thái đang chạy.",
        MANIFEST_HAS_OPERATIONAL_CHANGES:
            "Danh sách chuyến đã có thay đổi nghiệp vụ.",
        ABSENCE_ALREADY_DECIDED: "Yêu cầu đã được xử lý.",
    };
    return (
        <div
            role="alert"
            className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
            <AlertTriangle
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
            />
            <span>
                {labels[reason] ?? "Yêu cầu chưa đủ điều kiện để duyệt."}
            </span>
        </div>
    );
}

export function DecisionHelp({
    milestone,
}: {
    milestone: ServiceMilestone | null;
}) {
    if (!milestone) return null;
    return (
        <p className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            <CircleHelp aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
                Trước khi duyệt, xác nhận học sinh chưa lên xe và{" "}
                {ServiceMilestoneLabel({ milestone }).toLowerCase()}.
            </span>
        </p>
    );
}

export function formatServiceDate(value: string) {
    return value.split("-").reverse().join("/");
}

export function formatInstant(value: string, timezone?: string) {
    return new Intl.DateTimeFormat("vi-VN", {
        timeZone: timezone,
        dateStyle: "short",
        timeStyle: "short",
    }).format(new Date(value));
}
