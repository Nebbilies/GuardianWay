import { Suspense } from "react";
import { TripResultsSearchPage } from "@/modules/operations/trip-results/search-page";

export default function Page() {
    return (
        <Suspense fallback={<p role="status">Đang mở tra cứu…</p>}>
            <TripResultsSearchPage />
        </Suspense>
    );
}
