import { CheckCircle2, Clock3, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ApiError } from "@/lib/api-client";
import type { StopChangeStatus } from "./contracts";

export const statusLabels = {
    PENDING: "Chờ duyệt",
    APPROVED: "Đã duyệt",
    REJECTED: "Từ chối",
};
export const directionLabels = { PICKUP: "Chiều đón", DROPOFF: "Chiều trả" };
export const tripLabels = {
    PLANNED: "Đã chuẩn bị",
    OPEN: "Đang chạy",
    COMPLETED: "Đã hoàn tất",
    CANCELLED: "Đã hủy",
};
export const queuePath = "/admin/stop-changes";

const appearance = {
    PENDING: [
        Clock3,
        "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
    ],
    APPROVED: [
        CheckCircle2,
        "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
    ],
    REJECTED: [
        XCircle,
        "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
    ],
} as const;

export function DecisionStatus({ status }: { status: StopChangeStatus }) {
    const [Icon, color] = appearance[status];
    return (
        <Badge className={color}>
            <Icon aria-hidden="true" />
            {statusLabels[status]}
        </Badge>
    );
}

const problem: Record<string, string> = {
    STOP_CHANGE_ALREADY_REVIEWED:
        "Yêu cầu đã được xử lý. Xem kết quả mới nhất.",
    STOP_CHANGE_TRIP_NOT_PLANNED:
        "Chuyến đã mở, đã hủy hoặc đã qua hạn đổi điểm.",
    STOP_CHANGE_STUDENT_ABSENT:
        "Học sinh không còn trong danh sách dự kiến của chuyến.",
    STOP_CHANGE_TARGET_TRIP_INVALID:
        "Chuyến nhận không còn phù hợp. Kiểm tra ngày, chiều và điểm phục vụ.",
    STOP_CHANGE_STOP_NOT_ON_TRIP:
        "Chuyến đã đổi lộ trình. Kiểm tra điểm đang phục vụ.",
    STOP_CHANGE_TARGET_FULL: "Chuyến nhận đã hết chỗ. Chọn phương án khác.",
    TRIP_VERSION_CONFLICT:
        "Chuyến vừa được cập nhật. Xem lại phương án trước khi duyệt.",
    MANIFEST_HAS_OPERATIONAL_CHANGES:
        "Danh sách hành khách đã thay đổi. Kiểm tra lại điểm hiện hành.",
    MANIFEST_CAPACITY_EXCEEDED: "Chuyến nhận không còn đủ ghế.",
    TRIP_VEHICLE_CONFLICT: "Xe đã được phân công cho chuyến trùng giờ.",
    TRIP_DRIVER_CONFLICT: "Tài xế đã được phân công cho chuyến trùng giờ.",
};

export function blockingMessage(code: string | null) {
    return code
        ? (problem[code] ?? "Yêu cầu chưa đủ điều kiện để duyệt.")
        : "Yêu cầu chưa đủ điều kiện để duyệt.";
}

export function decisionError(error: unknown) {
    if (error instanceof ApiError) {
        if (problem[error.code]) return problem[error.code];
        if (error.status === 503)
            return "Tạm ngừng duyệt đổi điểm. Thử lại sau.";
        if (error.status === 400)
            return "Kiểm tra vị trí, giờ ghé và ghi chú xử lý.";
        if (error.status === 409)
            return "Dữ liệu chuyến đã thay đổi. Kiểm tra lại phương án.";
    }
    return "Chưa xác nhận được kết quả. Tải lại yêu cầu để kiểm tra trạng thái.";
}
