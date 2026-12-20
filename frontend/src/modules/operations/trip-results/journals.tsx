import { BusFront, Clock, MapPin } from "lucide-react";
import type { PupilResult } from "./contracts";
import { movementLabel, journalEntries } from "./presentation";
import { panel } from "./scoped-page";

export function PupilJournal({
    pupil,
    zone,
}: {
    pupil: PupilResult;
    zone: string;
}) {
    const entries = journalEntries(pupil.evidence);
    const date = new Intl.DateTimeFormat("vi-VN", {
        timeZone: zone,
        dateStyle: "short",
    });
    const clock = new Intl.DateTimeFormat("vi-VN", {
        timeZone: zone,
        hour: "2-digit",
        minute: "2-digit",
    });
    return (
        <section
            className={panel + " grid gap-4 p-5"}
            aria-labelledby="pupil-journal"
        >
            <h2 className="text-lg font-semibold" id="pupil-journal">
                Nhật ký của {pupil.student.name}
            </h2>
            {entries.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                    Chưa có mốc lên hoặc xuống xe.
                </p>
            ) : (
                <ol className="grid gap-0" aria-label="Mốc lên và xuống xe">
                    {entries.map((entry, index) => {
                        const day = date.format(new Date(entry.occurredAt));
                        const previous = entries[index - 1];
                        return (
                            <li key={entry.id}>
                                {(!previous ||
                                    date.format(
                                        new Date(previous.occurredAt),
                                    ) !== day) && (
                                    <p className="mb-2 mt-3 text-sm font-medium text-muted-foreground first:mt-0">
                                        {day}
                                    </p>
                                )}
                                <div className="grid grid-cols-[4rem_minmax(0,1fr)] gap-3">
                                    <time
                                        dateTime={entry.occurredAt}
                                        className="flex items-start gap-1.5 pt-1 text-sm font-medium tabular-nums"
                                    >
                                        <Clock
                                            aria-hidden="true"
                                            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                        />
                                        <span className="sr-only">Giờ </span>
                                        {clock.format(
                                            new Date(entry.occurredAt),
                                        )}
                                    </time>
                                    <div className="relative border-l border-border pb-4 pl-4 before:absolute before:-left-1 before:top-2 before:size-2 before:rounded-full before:bg-primary">
                                        <h3 className="font-semibold">
                                            {movementLabel[entry.kind]}
                                        </h3>
                                        <dl className="mt-1 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[minmax(7rem,auto)_1fr]">
                                            <div>
                                                <dt className="sr-only">Xe</dt>
                                                <dd className="flex items-start gap-1.5">
                                                    <BusFront
                                                        aria-hidden="true"
                                                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                                    />
                                                    {entry.vehicleCode ??
                                                        "Chưa rõ"}
                                                </dd>
                                            </div>
                                            <div>
                                                <dt className="sr-only">
                                                    Điểm
                                                </dt>
                                                <dd className="flex items-start gap-1.5">
                                                    <MapPin
                                                        aria-hidden="true"
                                                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                                    />
                                                    {entry.stopName ??
                                                        "Chưa rõ"}
                                                </dd>
                                            </div>
                                        </dl>
                                    </div>
                                </div>
                            </li>
                        );
                    })}
                </ol>
            )}
        </section>
    );
}
