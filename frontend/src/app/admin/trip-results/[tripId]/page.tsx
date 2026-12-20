import { Suspense } from "react";
import { TripResultsDetailPage } from "@/modules/operations/trip-results/detail-page";

export default async function Page({
    params,
}: {
    params: Promise<{ tripId: string }>;
}) {
    const { tripId } = await params;
    return (
        <Suspense fallback={<p role="status">Đang mở kết quả…</p>}>
            <TripResultsDetailPage tripId={tripId} />
        </Suspense>
    );
}
