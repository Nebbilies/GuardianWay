import { z } from "zod";
import type { Draft } from "./review";

export function reviewDraftKey(
    schoolId: string,
    accountId: string,
    registrationId: string,
) {
    return (
        "guardianway.registration-review.draft.v2:" +
        schoolId +
        ":" +
        accountId +
        ":" +
        registrationId
    );
}
export function readReviewDraft(key: string): Draft {
    try {
        const value = window.sessionStorage.getItem(key);
        if (value)
            return z
                .record(z.string(), z.uuid().nullable())
                .parse(JSON.parse(value));
    } catch {
        // Unsaved assignments can be entered again if storage is unavailable.
    }
    return {};
}
export function saveReviewDraft(key: string, draft: Draft | null) {
    try {
        if (draft) window.sessionStorage.setItem(key, JSON.stringify(draft));
        else window.sessionStorage.removeItem(key);
    } catch {
        // A server-side decision must not depend on browser storage.
    }
}
