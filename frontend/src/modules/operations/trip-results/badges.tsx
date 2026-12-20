import { Badge } from "@/components/ui/badge";
import type { PupilResult, TripResult } from "./contracts";
import { attendanceLabel, dispositionLabel, tripStatus } from "./presentation";

const colors = {
    slate: "border-slate-200 bg-slate-100 text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200",
    blue: "border-blue-200 bg-blue-100 text-blue-900 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-200",
    green: "border-emerald-200 bg-emerald-100 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
    violet: "border-violet-200 bg-violet-100 text-violet-900 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-200",
    amber: "border-amber-200 bg-amber-100 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200",
    red: "border-red-200 bg-red-100 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200",
    burgundy:
        "border-red-800 bg-red-800 text-white dark:border-red-500 dark:bg-red-900 dark:text-red-50",
};
const tripTones = {
    PLANNED: "blue",
    OPEN: "green",
    COMPLETED: "violet",
    CANCELLED: "red",
} as const;
const attendanceTones = {
    NOT_BOARDED: "slate",
    ON_BOARD: "green",
    ALIGHTED: "blue",
    REVIEW_REQUIRED: "amber",
} as const;
const dispositionTones = {
    ABSENT_APPROVED: "red",
    ABSENT_CONFIRMED: "burgundy",
    VERIFICATION_PENDING: "amber",
    REVIEW_REQUIRED: "amber",
} as const;

export function ResultTripBadge({ status }: { status: TripResult["status"] }) {
    return (
        <Badge variant="outline" className={colors[tripTones[status]]}>
            {tripStatus[status]}
        </Badge>
    );
}
export function AttendanceBadge({
    status,
}: {
    status: PupilResult["attendanceStatus"];
}) {
    return (
        <Badge variant="outline" className={colors[attendanceTones[status]]}>
            {attendanceLabel[status]}
        </Badge>
    );
}
export function DispositionBadge({
    status,
}: {
    status: PupilResult["disposition"];
}) {
    if (status === "NONE") return null;
    return (
        <Badge variant="outline" className={colors[dispositionTones[status]]}>
            {dispositionLabel[status]}
        </Badge>
    );
}
