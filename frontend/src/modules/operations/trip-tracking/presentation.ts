import { Check, Clock, Flag, MapPinOff } from "lucide-react";
import { schoolDateAt } from "@/lib/school-time";

export const gpsLabels = {
    FRESH: {
        label: "Vị trí mới",
        icon: Check,
        style: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
    },
    STALE: {
        label: "Vị trí cũ",
        icon: Clock,
        style: "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200",
    },
    NO_SIGNAL: {
        label: "Chưa nhận GPS",
        icon: MapPinOff,
        style: "bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-200",
    },
    ENDED: {
        label: "Đã kết thúc",
        icon: Flag,
        style: "bg-muted text-muted-foreground",
    },
} as const;

export const directionLabel = { PICKUP: "Đón", DROPOFF: "Trả" };
export const tileUrl = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";

export function trackingTime(
    value: string,
    timezone: string,
    now = new Date(),
) {
    const date = new Date(value);
    const sameDay =
        schoolDateAt(date, timezone) === schoolDateAt(now, timezone);
    return new Intl.DateTimeFormat("vi-VN", {
        timeZone: timezone,
        timeStyle: "short",
        ...(sameDay ? {} : { dateStyle: "short" }),
    }).format(date);
}
