"use client";

import { divIcon } from "leaflet";
import { useEffect, useRef, useState } from "react";
import {
    MapContainer,
    Marker,
    TileLayer,
    Tooltip,
    useMap,
} from "react-leaflet";
import "leaflet/dist/leaflet.css";
import type { TrackingTrip } from "./contracts";
import { tileUrl } from "./presentation";

const marker = divIcon({
    className: "rounded-full! border-2! border-white! bg-primary! shadow-md!",
    iconSize: [19, 19],
});
const selectedMarker = divIcon({
    className: "rounded-full! border-2! border-white! bg-amber-700! shadow-md!",
    iconSize: [25, 25],
});
const warningMarker = divIcon({
    className:
        "grid! place-items-center rounded-full! border-2! border-white! bg-amber-800! text-sm! font-bold text-white shadow-md!",
    iconSize: [23, 23],
    html: "!",
});

function Viewport({
    rows,
    page,
    selected,
}: {
    rows: TrackingTrip[];
    page: number;
    selected?: string;
}) {
    const map = useMap();
    const fittedPage = useRef<number | null>(null);
    const lastSelection = useRef<{ id?: string; centered: boolean }>({
        centered: false,
    });
    useEffect(() => {
        if (
            lastSelection.current.id !== selected ||
            fittedPage.current !== page
        ) {
            lastSelection.current = { id: selected, centered: false };
        }
        const target = rows.find(
            (row) => row.trip.id === selected,
        )?.latestPosition;
        if (target && !lastSelection.current.centered) {
            map.panTo([target.latitude, target.longitude], { animate: false });
            lastSelection.current.centered = true;
            fittedPage.current = page;
            return;
        }
        if (fittedPage.current === page) return;
        const points = rows.flatMap(({ latestPosition }) =>
            latestPosition
                ? [
                      [latestPosition.latitude, latestPosition.longitude] as [
                          number,
                          number,
                      ],
                  ]
                : [],
        );
        if (!points.length) return;
        map.fitBounds(points, {
            padding: [32, 32],
            maxZoom: 15,
            animate: false,
        });
        fittedPage.current = page;
    }, [map, page, rows, selected]);
    return null;
}

export default function TrackingMap({
    rows,
    page,
    selected,
    onSelect,
    interrupted,
}: {
    rows: TrackingTrip[];
    page: number;
    selected?: string;
    onSelect: (id: string) => void;
    interrupted: boolean;
}) {
    const [failed, setFailed] = useState(false);
    const [tileVersion, setTileVersion] = useState(0);
    return (
        <div className="relative h-full">
            {failed && (
                <div
                    role="status"
                    className="absolute inset-x-2 top-2 z-10 flex flex-wrap justify-center gap-2 rounded bg-card px-2 py-1 text-sm text-card-foreground shadow"
                >
                    Chưa tải đủ nền bản đồ.
                    <button
                        type="button"
                        className="underline"
                        onClick={() => {
                            setFailed(false);
                            setTileVersion((value) => value + 1);
                        }}
                    >
                        Tải lại nền
                    </button>
                </div>
            )}
            <MapContainer
                center={[10.832, 106.6297]}
                zoom={11}
                scrollWheelZoom={false}
                className="isolate h-full min-h-72 w-full"
            >
                <TileLayer
                    key={tileVersion}
                    url={tileUrl}
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                    eventHandlers={{ tileerror: () => setFailed(true) }}
                />
                <Viewport rows={rows} page={page} selected={selected} />
                {rows.map(({ trip, vehicle, latestPosition, freshness }) => {
                    if (!latestPosition) return null;
                    const warning = interrupted
                        ? "Chưa xác nhận độ mới"
                        : freshness.status === "STALE"
                          ? "Vị trí cũ"
                          : "";
                    const name =
                        latestPosition.vehicleCode ??
                        vehicle?.code ??
                        "Xe theo chuyến";
                    const title = warning
                        ? name + ", " + warning.toLowerCase()
                        : name;
                    return (
                        <Marker
                            key={trip.id}
                            position={[
                                latestPosition.latitude,
                                latestPosition.longitude,
                            ]}
                            icon={
                                warning
                                    ? warningMarker
                                    : selected === trip.id
                                      ? selectedMarker
                                      : marker
                            }
                            title={title}
                            alt={title}
                            eventHandlers={{
                                click: () => onSelect(trip.id),
                            }}
                        >
                            <Tooltip
                                direction="top"
                                offset={[0, -11]}
                                permanent={selected === trip.id}
                            >
                                {name}
                                {warning && <div>{warning}</div>}
                            </Tooltip>
                        </Marker>
                    );
                })}
            </MapContainer>
        </div>
    );
}
