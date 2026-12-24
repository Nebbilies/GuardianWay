"use client";

import dynamic from "next/dynamic";
import { Bus, Clock, MapPin, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR, { SWRConfig } from "swr";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api-client";
import { trackingApi, type TrackingTrip } from "./contracts";
import { directionLabel, gpsLabels, trackingTime } from "./presentation";

const TrackingMap = dynamic(() => import("./tracking-map"), {
    ssr: false,
    loading: () => (
        <p role="status" className="p-4">
            Đang mở bản đồ…
        </p>
    ),
});

const pollMs = 15_000;
function lostAccess(error: unknown) {
    return error instanceof ApiError && [401, 403, 404].includes(error.status);
}
const trackingOptions = {
    dedupingInterval: 1_000,
    focusThrottleInterval: 0,
    errorRetryInterval: pollMs,
    shouldRetryOnError: (error: unknown) => !lostAccess(error),
    provider: () => new Map(),
};

export default function TrackingScreen() {
    return (
        <SWRConfig value={trackingOptions}>
            <TrackingWorkspace />
        </SWRConfig>
    );
}

function GpsBadge({
    status,
    interrupted = false,
}: {
    status: TrackingTrip["freshness"]["status"];
    interrupted?: boolean;
}) {
    const unconfirmed = interrupted && status === "FRESH";
    const {
        icon: Icon,
        label,
        style,
    } = gpsLabels[unconfirmed ? "STALE" : status];
    return (
        <span
            className={`inline-flex w-fit items-center gap-1.5 rounded-sm px-2 py-1 text-xs font-semibold ${style}`}
        >
            <Icon aria-hidden size={14} />
            {unconfirmed ? "Chưa xác nhận độ mới" : label}
        </span>
    );
}

function TrackingWorkspace() {
    const [page, setPage] = useState(1);
    const [selected, setSelected] = useState<string>();
    const [connectionVersion, setConnectionVersion] = useState(0);
    useEffect(() => {
        const markOffline = () =>
            setConnectionVersion((version) => version + 1);
        window.addEventListener("offline", markOffline);
        return () => window.removeEventListener("offline", markOffline);
    }, []);

    async function readOnConnection<T>(read: () => Promise<T>) {
        const confirmedOn = navigator.onLine ? connectionVersion : -1;
        return { confirmedOn, value: await read() };
    }

    const listing = useSWR(
        ["tracking-page", page],
        ([, current]) => readOnConnection(() => trackingApi.list(current)),
        { refreshInterval: pollMs },
    );
    const details = useSWR(
        selected ? ["tracking-detail", selected] : null,
        ([, id]) => readOnConnection(() => trackingApi.detail(id)),
        {
            refreshInterval: (response) =>
                response?.value.freshness.status === "ENDED" ? 0 : pollMs,
        },
    );
    const denied =
        lostAccess(listing.error) ||
        (details.error instanceof ApiError && details.error.status === 401);
    const list = denied ? undefined : listing.data?.value;
    const rows = list?.data ?? [];
    const detail =
        denied || lostAccess(details.error) ? undefined : details.data?.value;
    const listInterrupted =
        Boolean(listing.error) ||
        (listing.data !== undefined &&
            listing.data.confirmedOn !== connectionVersion);
    const detailInterrupted =
        Boolean(details.error) ||
        (detail !== undefined &&
            detail.freshness.status !== "ENDED" &&
            details.data?.confirmedOn !== connectionVersion);
    const position = detail?.latestPosition;
    const listBusy = listing.isLoading || listing.isValidating;
    const lastPage = Math.max(1, list?.metadata.pageCount ?? 1);

    function changePage(next: number) {
        setSelected(undefined);
        setPage(next);
    }

    return (
        <div className="mx-auto grid w-full max-w-screen-2xl gap-5 p-4 sm:p-6">
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">
                        Theo dõi xe
                    </h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Vị trí đã ghi nhận của các chuyến đang chạy
                    </p>
                </div>
                <Button
                    variant="outline"
                    className="min-h-11"
                    disabled={listBusy || details.isValidating}
                    onClick={() => {
                        void listing.mutate();
                        if (selected) void details.mutate();
                    }}
                >
                    <RefreshCw aria-hidden /> Tải lại
                </Button>
            </header>

            {(denied || listInterrupted) && (
                <p
                    role="status"
                    className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-200"
                >
                    {denied
                        ? "Phiên đã hết hạn hoặc bạn không có quyền xem chuyến."
                        : list
                          ? "Chưa thể cập nhật. Đang hiển thị dữ liệu đã nhận."
                          : "Chưa tải được các chuyến. Thử tải lại."}
                </p>
            )}

            <div className="grid items-start gap-4 xl:grid-cols-[minmax(17rem,22rem)_minmax(0,1fr)]">
                <section
                    aria-labelledby="active-trips"
                    className="min-w-0 rounded-md border bg-card"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b p-4">
                        <h2 id="active-trips" className="font-semibold">
                            Chuyến đang chạy
                        </h2>
                        {list && (
                            <span className="text-sm tabular-nums text-muted-foreground">
                                {list.metadata.totalCount} chuyến
                            </span>
                        )}
                    </div>
                    {!denied && listing.isLoading && !list && (
                        <p role="status" className="p-4 text-sm">
                            Đang tải chuyến…
                        </p>
                    )}
                    {!rows.length && list && (
                        <p className="p-4 text-sm text-muted-foreground">
                            {page > lastPage
                                ? "Trang này không còn chuyến."
                                : "Hiện chưa có chuyến đang chạy."}
                        </p>
                    )}
                    <ul className="divide-y">
                        {rows.map((row) => (
                            <li key={row.trip.id}>
                                <button
                                    type="button"
                                    aria-pressed={selected === row.trip.id}
                                    className="grid w-full gap-2 px-4 py-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                                    onClick={() => setSelected(row.trip.id)}
                                >
                                    <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                                        <span className="font-semibold">
                                            {row.vehicle?.code ??
                                                "Đang chờ phân công"}
                                        </span>
                                        <span className="text-sm">
                                            {directionLabel[row.trip.direction]}
                                        </span>
                                    </span>
                                    {row.vehicle && (
                                        <span className="text-sm text-muted-foreground">
                                            {row.vehicle.plateNumber}
                                        </span>
                                    )}
                                    <GpsBadge
                                        status={row.freshness.status}
                                        interrupted={listInterrupted}
                                    />
                                </button>
                            </li>
                        ))}
                    </ul>
                    {list && (lastPage > 1 || page > lastPage) && (
                        <nav
                            aria-label="Trang danh sách chuyến"
                            className="flex flex-wrap items-center justify-between gap-2 border-t p-3"
                        >
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page <= 1}
                                onClick={() =>
                                    changePage(
                                        Math.max(
                                            1,
                                            Math.min(page - 1, lastPage),
                                        ),
                                    )
                                }
                            >
                                Trước
                            </Button>
                            <span className="text-sm">
                                Trang {page}/{lastPage}
                            </span>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page >= lastPage}
                                onClick={() => changePage(page + 1)}
                            >
                                Sau
                            </Button>
                        </nav>
                    )}
                </section>
                <div className="grid min-w-0 gap-4">
                    <section
                        aria-label="Bản đồ vị trí xe"
                        className="h-[clamp(19rem,48vh,36rem)] overflow-hidden rounded-md border bg-muted"
                    >
                        <TrackingMap
                            rows={rows}
                            page={page}
                            selected={selected}
                            onSelect={setSelected}
                            interrupted={listInterrupted}
                        />
                    </section>
                    <section
                        aria-labelledby="trip-position"
                        className="grid gap-3 rounded-md border bg-card p-4"
                    >
                        <h2
                            id="trip-position"
                            className="flex items-center gap-2 font-semibold"
                        >
                            <MapPin size={18} aria-hidden /> Vị trí gần nhất
                        </h2>
                        {!selected && (
                            <p className="text-sm text-muted-foreground">
                                Chọn một chuyến để xem giờ và xe đã gửi vị trí.
                            </p>
                        )}
                        {!denied && selected && details.isLoading && (
                            <p role="status" className="text-sm">
                                Đang tải vị trí…
                            </p>
                        )}
                        {!denied && selected && detailInterrupted && (
                            <p
                                role="status"
                                className="text-sm text-muted-foreground"
                            >
                                {lostAccess(details.error)
                                    ? "Chuyến này hiện không xem được."
                                    : detail
                                      ? "Chưa thể cập nhật vị trí. Kiểm tra kết nối rồi tải lại."
                                      : "Chưa đọc được vị trí chuyến. Thử tải lại."}
                            </p>
                        )}
                        {detail && (
                            <>
                                <div className="flex flex-wrap items-center gap-3">
                                    <span className="flex items-center gap-2 font-medium">
                                        <Bus size={17} aria-hidden />{" "}
                                        {detail.vehicle?.code ??
                                            "Đang chờ phân công"}
                                    </span>
                                    <GpsBadge
                                        status={detail.freshness.status}
                                        interrupted={detailInterrupted}
                                    />
                                </div>
                                {position ? (
                                    <dl className="flex flex-wrap items-start gap-x-6 gap-y-2 text-sm">
                                        <div className="grid gap-1">
                                            <dt className="text-muted-foreground">
                                                Xe ghi lúc
                                            </dt>
                                            <dd>
                                                <time
                                                    className="flex items-center gap-1.5 tabular-nums"
                                                    dateTime={
                                                        position.measuredAt
                                                    }
                                                >
                                                    <Clock
                                                        size={16}
                                                        aria-hidden
                                                    />
                                                    {trackingTime(
                                                        position.measuredAt,
                                                        detail.schoolTimezone,
                                                    )}
                                                </time>
                                            </dd>
                                        </div>
                                        {position.vehicleId !==
                                            detail.vehicle?.id && (
                                            <div className="grid gap-1">
                                                <dt className="text-muted-foreground">
                                                    Xe gửi vị trí
                                                </dt>
                                                <dd>
                                                    {position.vehicleCode ??
                                                        "Chưa có mã xe"}
                                                </dd>
                                            </div>
                                        )}
                                    </dl>
                                ) : (
                                    <p className="text-sm text-muted-foreground">
                                        Chuyến chưa có vị trí GPS được ghi nhận.
                                    </p>
                                )}
                            </>
                        )}
                    </section>
                </div>
            </div>
        </div>
    );
}
