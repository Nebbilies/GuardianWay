import { PassengerAssignmentsPage } from "@/modules/planning/route-plans/assignment-page";

export default async function Page({
    params,
}: {
    params: Promise<{ id: string }>;
}) {
    const { id } = await params;
    return <PassengerAssignmentsPage planId={id} />;
}
