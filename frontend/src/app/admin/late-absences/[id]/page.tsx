import { LateAbsenceDetail } from "@/modules/transport/late-absence/detail";

export default async function Page({
    params,
}: {
    params: Promise<{ id: string }>;
}) {
    const { id } = await params;
    return <LateAbsenceDetail id={id} />;
}
