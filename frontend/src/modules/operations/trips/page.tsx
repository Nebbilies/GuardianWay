"use client";
import { ListPage } from "@/components/custom/list-page";
import { RecordStatus } from "@/components/custom/record-status";
import { DataTable } from "@/components/custom/data-table";
import { TemporalField } from "@/components/custom/temporal-field";
import { ChoiceField, Choice } from "@/components/custom/choice-field";
import { useRef, useState, type FormEvent } from "react";
import useSWR, { useSWRConfig } from "swr";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api-client";
import { ErrorNotice } from "@/components/error-notice";
import { FormDialog } from "@/components/custom/form-dialog";
import { Badge } from "@/components/ui/badge";
import { getErrorMessage } from "@/lib/i18n";
import { searchText } from "@/lib/search-text";
import { getSchoolContext } from "@/modules/system/schools/contracts";
import { tripApi, type Trip } from "./contracts";
import { TripForm } from "./form";
import { tripDirectionLabel, tripReferenceLabel } from "./labels";
import { manifestApi } from "./manifest-contracts";

type TripManifest = Awaited<ReturnType<typeof manifestApi.get>>;

function TripPassengerList({ trip, passengers }: TripManifest) {
    const [search, setSearch] = useState("");
    const results = useRef<HTMLDivElement>(null);
    const unprepared = "Chuyến này chưa được chuẩn bị danh sách dự kiến.";
    if (passengers.length === 0) {
        return (
            <p className="text-muted-foreground">
                {trip.passengerManifestPrepared
                    ? "Không có học sinh dự kiến cho chuyến này."
                    : unprepared}
            </p>
        );
    }
    const term = searchText(search);
    type Passenger = TripManifest["passengers"][number];
    const groups = new Map<
        string,
        { name: string; sequenceNo: number; passengers: Passenger[] }
    >();
    for (const passenger of passengers) {
        if (
            term &&
            !searchText(passenger.student.name).includes(term) &&
            !searchText(passenger.student.code).includes(term)
        )
            continue;
        const group = groups.get(passenger.tripStopId);
        if (group) group.passengers.push(passenger);
        else
            groups.set(passenger.tripStopId, {
                name: passenger.stop.name,
                sequenceNo: passenger.sequenceNo,
                passengers: [passenger],
            });
    }
    const ordered = [...groups].sort(
        ([, a], [, b]) => a.sequenceNo - b.sequenceNo,
    );

    return (
        <>
            {!trip.passengerManifestPrepared && (
                <p className="text-muted-foreground">{unprepared}</p>
            )}
            <Input
                type="search"
                aria-label="Tìm theo tên hoặc mã học sinh"
                aria-controls="trip-passenger-results"
                placeholder="Tìm theo tên hoặc mã học sinh"
                className="sm:max-w-xs"
                value={search}
                onChange={(event) => {
                    setSearch(event.target.value);
                    if (results.current) results.current.scrollTop = 0;
                }}
            />
            <div
                ref={results}
                id="trip-passenger-results"
                role="region"
                aria-label="Kết quả danh sách học sinh"
                tabIndex={0}
                className="max-h-[min(16rem,40dvh)] space-y-2 overflow-y-auto overscroll-y-contain rounded-md focus-visible:outline-2 focus-visible:outline-ring"
            >
                {ordered.length === 0 ? (
                    <p role="status" className="py-2 text-muted-foreground">
                        Không tìm thấy học sinh phù hợp.
                    </p>
                ) : (
                    ordered.map(([id, group]) => (
                        <div className="rounded-md border" key={id}>
                            <h4 className="wrap-break-word border-b bg-muted/50 px-3 py-2 font-medium">
                                {group.sequenceNo}. {group.name}
                            </h4>
                            <ul className="divide-y">
                                {group.passengers.map((passenger) => (
                                    <li
                                        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
                                        key={passenger.id}
                                    >
                                        <span className="min-w-0 wrap-break-word">
                                            {passenger.student.name}
                                        </span>
                                        {passenger.disposition !==
                                            "EXPECTED" && (
                                            <Badge variant="outline">
                                                {passenger.disposition ===
                                                "ABSENT_APPROVED"
                                                    ? "Nghỉ"
                                                    : "Chưa rõ trạng thái"}
                                            </Badge>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))
                )}
            </div>
        </>
    );
}

function TripDetails({ id }: { id: string }) {
    const { data, error } = useSWR(["trip-detail", id], () => tripApi.get(id));
    const {
        data: manifest,
        error: manifestError,
        isValidating: loadingManifest,
        mutate: retryManifest,
    } = useSWR(["trip-passengers", id], () => manifestApi.get(id), {
        shouldRetryOnError: false,
    });
    const { data: school, error: schoolError } = useSWR(
        "school-context",
        getSchoolContext,
    );
    if (error) return <ErrorNotice error={error} />;
    if (!data) return <p>Đang tải…</p>;
    const stopTime = school
        ? {
              clock: new Intl.DateTimeFormat("vi-VN", {
                  timeZone: school.timezone,
                  timeStyle: "medium",
              }),
              calendar: new Intl.DateTimeFormat("vi-VN", {
                  timeZone: school.timezone,
                  dateStyle: "short",
              }),
          }
        : null;
    return (
        <div className="space-y-4 text-sm">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">
                    Chuyến {tripDirectionLabel(data.direction).toLowerCase()}
                </span>
                <time dateTime={data.serviceDate}>{data.serviceDate}</time>
                <RecordStatus value={data.status} />
            </p>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                <div className="space-y-0.5">
                    <dt className="text-xs text-muted-foreground">
                        Xe dự kiến
                    </dt>
                    <dd className="wrap-break-word font-medium">
                        {data.vehicleLabel
                            ? tripReferenceLabel(data.vehicleLabel)
                            : "Chưa phân công"}
                    </dd>
                </div>
                <div className="space-y-0.5">
                    <dt className="text-xs text-muted-foreground">
                        Tài xế dự kiến
                    </dt>
                    <dd className="wrap-break-word font-medium">
                        {data.driverLabel
                            ? tripReferenceLabel(data.driverLabel)
                            : "Chưa phân công"}
                    </dd>
                </div>
            </dl>
            <ol className="space-y-2">
                {data.stops.map((stop) => (
                    <li
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 rounded-md border p-3"
                        key={stop.id}
                    >
                        <div className="min-w-0 wrap-break-word">
                            <p className="font-medium">
                                {stop.sequenceNo}. {stop.stopSnapshot.name}
                            </p>
                            <p className="text-muted-foreground">
                                {stop.stopSnapshot.address}
                            </p>
                        </div>
                        {stopTime ? (
                            <time
                                className="flex flex-col gap-1 text-right text-foreground"
                                dateTime={stop.plannedAt}
                            >
                                <span className="text-xl leading-none font-semibold tabular-nums">
                                    {stopTime.clock.format(
                                        new Date(stop.plannedAt),
                                    )}
                                </span>
                                <span className="text-sm">
                                    {stopTime.calendar.format(
                                        new Date(stop.plannedAt),
                                    )}
                                </span>
                            </time>
                        ) : (
                            <p className="max-w-28 text-right text-xs text-muted-foreground">
                                {schoolError
                                    ? "Chưa tải được giờ ghé"
                                    : "Đang tải giờ ghé…"}
                            </p>
                        )}
                    </li>
                ))}
            </ol>
            <section
                className="space-y-2"
                aria-labelledby="trip-passenger-list-title"
            >
                <h3 id="trip-passenger-list-title" className="font-semibold">
                    Danh sách học sinh dự kiến
                </h3>
                {manifestError ? (
                    <>
                        <ErrorNotice error={manifestError} />
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void retryManifest()}
                            disabled={loadingManifest}
                        >
                            Thử lại
                        </Button>
                    </>
                ) : manifest ? (
                    <TripPassengerList {...manifest} />
                ) : (
                    <p role="status" className="text-muted-foreground">
                        Đang tải danh sách dự kiến…
                    </p>
                )}
            </section>
            {data.cancellationReason ? (
                <p>Lý do hủy: {data.cancellationReason}</p>
            ) : null}
        </div>
    );
}
export function TripsPage() {
    const { mutate: mutateCache } = useSWRConfig();
    const refreshTrips = (id?: string) =>
        mutateCache(
            (key) =>
                Array.isArray(key) &&
                (key[0] === "trips" ||
                    (id !== undefined &&
                        key[1] === id &&
                        (key[0] === "trip-detail" ||
                            key[0] === "trip-passengers"))),
            undefined,
        );
    const [page, setPage] = useState(1),
        [status, setStatus] = useState(""),
        [date, setDate] = useState(""),
        [editing, setEditing] = useState<Trip>(),
        [open, setOpen] = useState(false),
        [busy, setBusy] = useState(false),
        [cancel, setCancel] = useState<Trip>(),
        [detailId, setDetailId] = useState<string>();
    const { data, error, isValidating, mutate } = useSWR(
        ["trips", page, status, date],
        () => tripApi.list({ page, status, serviceDate: date || undefined }),
    );
    const { data: school } = useSWR("school-context", getSchoolContext);
    const time = (value: string) =>
        school
            ? new Intl.DateTimeFormat("vi-VN", {
                  timeZone: school.timezone,
                  hour: "2-digit",
                  minute: "2-digit",
              }).format(new Date(value))
            : value;
    async function submit(input: unknown) {
        setBusy(true);
        try {
            if (editing) await tripApi.update(editing.id, input);
            else await tripApi.create(input);
            await refreshTrips(editing?.id);
            setOpen(false);
            toast.success("Đã lưu chuyến chuẩn bị.");
        } catch (error) {
            if (
                error instanceof ApiError &&
                ["TRIP_VERSION_CONFLICT", "TRIP_NOT_PLANNED"].includes(
                    error.code,
                )
            ) {
                setOpen(false);
                setEditing(undefined);
                setCancel(undefined);
            }
            toast.error(getErrorMessage(error));
            await mutate();
        } finally {
            setBusy(false);
        }
    }
    async function cancelTrip(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!cancel) return;
        const reason = String(
            new FormData(event.currentTarget).get("reason") ?? "",
        );
        setBusy(true);
        try {
            await tripApi.cancel(cancel.id, {
                expectedDataVersion: cancel.dataVersion,
                reason,
            });
            await refreshTrips(cancel.id);
            setCancel(undefined);
            toast.success("Đã hủy chuyến.");
        } catch (error) {
            if (
                error instanceof ApiError &&
                ["TRIP_VERSION_CONFLICT", "TRIP_NOT_PLANNED"].includes(
                    error.code,
                )
            ) {
                setOpen(false);
                setEditing(undefined);
                setCancel(undefined);
            }
            toast.error(getErrorMessage(error));
            await mutate();
        } finally {
            setBusy(false);
        }
    }
    return (
        <ListPage
            title={<>Chuẩn bị chuyến</>}
            actions={
                <Button
                    onClick={() => {
                        setEditing(undefined);
                        setOpen(true);
                    }}
                >
                    Tạo chuyến
                </Button>
            }
        >
            <div className="gw-filters">
                <TemporalField
                    label="Ngày phục vụ"
                    type="date"
                    value={date}
                    onValueChange={(value) => {
                        setDate(value);
                        setPage(1);
                    }}
                />
                <div className="grid min-w-36 gap-2">
                    <label
                        htmlFor="trip-status-filter"
                        className="text-sm font-medium"
                    >
                        Trạng thái
                    </label>
                    <ChoiceField
                        id="trip-status-filter"
                        aria-label="Lọc trạng thái chuyến"
                        value={status}
                        onValueChange={(value) => {
                            setStatus(value);
                            setPage(1);
                        }}
                    >
                        <Choice value="">Tất cả</Choice>
                        <Choice value="PLANNED">Chuẩn bị</Choice>
                        <Choice value="CANCELLED">Đã hủy</Choice>
                        <Choice value="OPEN">Đang chạy (lịch sử)</Choice>
                        <Choice value="COMPLETED">Hoàn tất (lịch sử)</Choice>
                    </ChoiceField>
                </div>
            </div>
            <DataTable
                label="Chuyến đi"
                empty="Chưa có chuyến đi."
                rows={data?.data}
                error={error}
                refreshing={isValidating}
                retry={() => void mutate()}
                pagination={data?.metadata}
                onPage={setPage}
                pageSize={10}
                clearFilters={
                    date || status
                        ? () => {
                              setDate("");
                              setStatus("");
                              setPage(1);
                          }
                        : undefined
                }
                emptyAction={
                    <Button
                        onClick={() => {
                            setEditing(undefined);
                            setOpen(true);
                        }}
                    >
                        Tạo chuyến
                    </Button>
                }
                columns={[
                    {
                        header: "Ngày / chiều",
                        cell: (row) => (
                            <>
                                {row.serviceDate} /{" "}
                                {tripDirectionLabel(row.direction)}
                            </>
                        ),
                    },
                    {
                        header: "Giờ dự kiến",
                        cell: (row) => <>{time(row.plannedStartAt)}</>,
                    },
                    {
                        header: "Nguồn lực dự kiến",
                        cell: (row) => (
                            <>
                                {row.vehicleLabel
                                    ? tripReferenceLabel(row.vehicleLabel)
                                    : "Chưa có xe"}
                                <p className="text-muted-foreground">
                                    {row.driverLabel
                                        ? tripReferenceLabel(row.driverLabel)
                                        : "Chưa có tài xế"}
                                </p>
                            </>
                        ),
                    },
                    {
                        header: "Trạng thái",
                        cell: (row) => <RecordStatus value={row.status} />,
                    },
                    {
                        header: "Thao tác",
                        cell: (row) => (
                            <>
                                <div className="flex gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setDetailId(row.id)}
                                    >
                                        Chi tiết
                                    </Button>
                                    {row.status === "PLANNED" ? (
                                        <>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                disabled={busy}
                                                onClick={() => {
                                                    setEditing(row);
                                                    setOpen(true);
                                                }}
                                            >
                                                Sửa
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                disabled={busy}
                                                onClick={() => setCancel(row)}
                                            >
                                                Hủy
                                            </Button>
                                        </>
                                    ) : null}
                                </div>
                            </>
                        ),
                    },
                ]}
            />
            <FormDialog
                busy={busy}
                size="md"
                isOpen={open}
                onClose={() => setOpen(false)}
                title={editing ? "Sửa chuẩn bị chuyến" : "Tạo chuyến từ lịch"}
            >
                <TripForm
                    key={editing?.id ?? "new"}
                    initialData={editing}
                    busy={busy}
                    onSubmit={submit}
                    onCancel={() => setOpen(false)}
                />
            </FormDialog>
            {cancel ? (
                <FormDialog
                    busy={busy}
                    size="sm"
                    isOpen
                    onClose={() => setCancel(undefined)}
                    title="Hủy chuyến"
                >
                    <form onSubmit={cancelTrip} className="space-y-4">
                        <p className="text-sm">
                            Chưa hỗ trợ khôi phục chuyến đã hủy. Không thể tạo
                            lại chuyến cùng lịch, ngày và chiều. Nếu cần đổi
                            giờ/xe/tài xế, dùng Sửa.
                        </p>
                        <Input
                            aria-label="Lý do hủy"
                            name="reason"
                            placeholder="Lý do hủy"
                            required
                            disabled={busy}
                        />
                        <Button
                            type="submit"
                            variant="destructive"
                            disabled={busy}
                        >
                            Xác nhận hủy
                        </Button>
                    </form>
                </FormDialog>
            ) : null}
            {detailId ? (
                <FormDialog
                    size="lg"
                    isOpen
                    onClose={() => setDetailId(undefined)}
                    title="Chi tiết chuyến"
                >
                    <TripDetails id={detailId} />
                </FormDialog>
            ) : null}
        </ListPage>
    );
}
