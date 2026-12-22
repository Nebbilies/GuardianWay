import { Suspense } from "react";
import { StopChangeList } from "@/modules/transport/stop-change/list";

export default function Page() {
    return (
        <Suspense fallback={<p role="status">Đang tải yêu cầu đổi điểm…</p>}>
            <StopChangeList />
        </Suspense>
    );
}
