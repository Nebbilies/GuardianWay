"use client";
import { useState } from "react";
import { SWRConfig } from "swr";
import { AssignmentBoard } from "@/modules/planning/route-plans/assignment-page";
import { createAssignmentFixture } from "../../../../../fixtures/transport/passenger-assignments";

export function AssignmentPreview() {
    const [{ plan, source }] = useState(createAssignmentFixture);
    return (
        <SWRConfig value={{ provider: () => new Map() }}>
            <AssignmentBoard plan={plan} source={source} />
        </SWRConfig>
    );
}
