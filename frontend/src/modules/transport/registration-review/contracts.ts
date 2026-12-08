import { z } from "zod";
import {
    callApi,
    instant,
    listPath,
    localDate,
    pageSchema,
    parseInput,
    type ApiCall,
    type ListParams,
} from "@/lib/http/contracts";
import { stopApi, type Stop } from "@/modules/planning/stops/contracts";

const reference = z.object({
    id: z.uuid(),
    code: z.string(),
    name: z.string(),
});
export const registrationSchema = z.object({
    id: z.uuid(),
    student: reference,
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]),
    submittedAt: instant,
    submittedBy: z.string(),
    reviewNote: z.string().nullable(),
    review: z.object({ reviewer: z.string(), reviewedAt: instant }).nullable(),
    days: z.array(
        z.object({
            id: z.uuid(),
            serviceDate: localDate,
            direction: z.enum(["PICKUP", "DROPOFF"]),
            requestedStop: reference.nullable(),
            requestedAddress: z.string().nullable(),
            approvedStop: reference.nullable(),
        }),
    ),
});
export type ReviewRegistration = z.infer<typeof registrationSchema>;
export type ReviewScope = {
    schoolId: string;
    accountId: string;
    timezone: string;
};
export type RegistrationQuery = ListParams & {
    status?: ReviewRegistration["status"];
    studentId?: string;
};

const approveBody = z
    .object({
        assignments: z
            .array(
                z
                    .object({
                        registrationDayId: z.uuid(),
                        approvedStopId: z.uuid(),
                    })
                    .strict(),
            )
            .min(1)
            .max(1000),
    })
    .strict();
const rejectBody = z
    .object({ reviewNote: z.string().trim().min(1).max(1000) })
    .strict();
export function approveRegistrationRequest(
    id: string,
    input: unknown,
): ApiCall {
    return {
        path: "/service-registrations/" + id + "/approve",
        method: "POST",
        body: parseInput(approveBody, input),
    };
}
export function rejectRegistrationRequest(id: string, input: unknown): ApiCall {
    return {
        path: "/service-registrations/" + id + "/reject",
        method: "POST",
        body: parseInput(rejectBody, input),
    };
}
export const registrationApi = {
    list: (query: RegistrationQuery) =>
        callApi(
            { path: listPath("/service-registrations", query), method: "GET" },
            pageSchema(registrationSchema),
        ),
    get: (id: string) =>
        callApi(
            { path: "/service-registrations/" + id, method: "GET" },
            registrationSchema,
        ),
    approve: (id: string, input: unknown) =>
        callApi(approveRegistrationRequest(id, input), registrationSchema),
    reject: (id: string, input: unknown) =>
        callApi(rejectRegistrationRequest(id, input), registrationSchema),
};

export async function loadCatalogue(schoolId: string): Promise<Stop[]> {
    const stops = new Map<string, Stop>();
    let page: number | null = 1;
    while (page !== null) {
        const result = await stopApi.list({
            page,
            limit: 100,
            sort: "code",
            kind: "SERVICE_POINT",
        });
        for (const stop of result.data)
            if (stop.schoolId === schoolId) stops.set(stop.id, stop);
        page = result.metadata.nextPage;
    }
    return [...stops.values()];
}
