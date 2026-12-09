import { notFound } from "next/navigation";
import { AssignmentPreview } from "./preview";

export default function Page() {
    if (process.env.NODE_ENV !== "development") notFound();
    return <AssignmentPreview />;
}
