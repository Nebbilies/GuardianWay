import { StopChangeDetail } from "@/modules/transport/stop-change/detail";

export default async function Page({
    params,
    searchParams,
}: {
    params: Promise<{ id: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ id }, query] = await Promise.all([params, searchParams]);
    const filters = new URLSearchParams();
    for (const key of ["status", "direction", "serviceDate", "page"]) {
        const value = query[key];
        if (typeof value === "string") filters.set(key, value);
    }
    return <StopChangeDetail id={id} queueQuery={filters.toString()} />;
}
