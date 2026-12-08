"use client";

import { useId, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { ErrorNotice } from "@/components/error-notice";
import { ListPage } from "@/components/custom/list-page";
import { Button } from "@/components/ui/button";
import { currentUser } from "@/modules/system/auth/contracts";
import { getSchoolContext } from "@/modules/system/schools/contracts";
import { registrationApi, type ReviewScope } from "./contracts";
import { readReviewDraft, reviewDraftKey, saveReviewDraft } from "./drafts";
import { ReviewList } from "./list";
import { ReviewDetails, type Decision } from "./detail";
import {
    approvalAssignments,
    assignDays,
    type ReviewRegistration,
} from "./review";

type View =
    | { id: string; initialStatus?: never }
    | { id?: never; initialStatus: ReviewRegistration["status"] };
async function loadScope(): Promise<ReviewScope | null> {
    const [{ user }, school] = await Promise.all([
        currentUser(),
        getSchoolContext(),
    ]);
    if (user.role !== "ADMIN" || user.schoolId !== school.id) return null;
    return {
        schoolId: school.id,
        accountId: user.id,
        timezone: school.timezone,
    };
}
export function ReviewPage(view: View) {
    const scope = useSWR(["registration-review-scope", useId()], loadScope, {
        revalidateOnMount: true,
        dedupingInterval: 0,
    });
    if (scope.error || scope.isLoading || (scope.isValidating && !scope.data))
        return (
            <ListPage title="Đăng ký xe">
                {scope.error ? (
                    <>
                        <ErrorNotice error={scope.error} />
                        <Button
                            variant="outline"
                            onClick={() => void scope.mutate()}
                        >
                            Thử lại
                        </Button>
                    </>
                ) : (
                    <p role="status">Đang tải đăng ký xe…</p>
                )}
            </ListPage>
        );
    if (!scope.data)
        return (
            <ListPage title="Đăng ký xe">
                <p>Chức năng dành cho quản trị trường.</p>
            </ListPage>
        );
    const key = scope.data.schoolId + ":" + scope.data.accountId;
    return view.id === undefined ? (
        <ReviewList
            key={key + view.initialStatus}
            scope={scope.data}
            initialStatus={view.initialStatus}
        />
    ) : (
        <ReviewDetail key={key + view.id} id={view.id} scope={scope.data} />
    );
}

function ReviewDetail({ id, scope }: { id: string; scope: ReviewScope }) {
    const { mutate } = useSWRConfig();
    const registration = useSWR(
        ["service-registration", scope.schoolId, scope.accountId, id],
        () => registrationApi.get(id),
    );
    const draftKey = reviewDraftKey(scope.schoolId, scope.accountId, id);
    const [draft, setDraft] = useState(() => readReviewDraft(draftKey));
    if (registration.error || !registration.data)
        return (
            <ListPage title="Chi tiết đăng ký">
                {registration.error ? (
                    <>
                        <ErrorNotice error={registration.error} />
                        <Button
                            variant="outline"
                            onClick={() => void registration.mutate()}
                        >
                            Thử lại
                        </Button>
                    </>
                ) : (
                    <p role="status">Đang tải đăng ký xe…</p>
                )}
            </ListPage>
        );
    const row = registration.data;
    async function decide(decision: Decision) {
        try {
            const result =
                decision.kind === "reject"
                    ? await registrationApi.reject(id, {
                          reviewNote: decision.reason,
                      })
                    : await registrationApi.approve(id, {
                          assignments: approvalAssignments(
                              row,
                              draft,
                              decision.stops,
                          ),
                      });
            saveReviewDraft(draftKey, null);
            setDraft({});
            await registration.mutate(result, { revalidate: false });
            void mutate(
                (key) =>
                    Array.isArray(key) &&
                    key[0] === "service-registrations" &&
                    key[1] === scope.schoolId &&
                    key[2] === scope.accountId,
                undefined,
                { revalidate: true },
            ).catch(() => undefined);
        } catch (error) {
            // Reconcile a concurrent review or a lost response with server state.
            void registration.mutate().catch(() => undefined);
            throw error;
        }
    }
    return (
        <ReviewDetails
            registration={row}
            registrations={[]}
            draft={draft}
            schoolId={scope.schoolId}
            timezone={scope.timezone}
            onAssign={(days, pointId) => {
                const next = assignDays(draft, days, pointId);
                setDraft(next);
                saveReviewDraft(draftKey, next);
            }}
            onDecision={decide}
        />
    );
}
