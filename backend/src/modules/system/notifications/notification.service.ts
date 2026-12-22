import { z } from "zod";
import {
    createCipheriv,
    createDecipheriv,
    createHash,
    randomBytes,
} from "node:crypto";
import { transaction, type Database } from "../../../config/database";
import { requireSchoolRoles, type Principal } from "../../../http/principal";
import {
    AuthorizationError,
    ConflictError,
    NotFoundError,
    ServiceUnavailableError,
} from "../../../errors/http-errors";
import { pageResult } from "../../../http/contracts/pagination";
import { notificationRepository as repository } from "./notification.repository";

export const inboxQuery = z
    .object({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(10),
    })
    .strict();
export const inboxRow = z.object({
    id: z.uuid(),
    notificationId: z.uuid(),
    title: z.string(),
    body: z.string(),
    eventKind: z.string(),
    requestId: z.uuid().nullable(),
    tripId: z.uuid().nullable(),
    createdAt: z.date(),
    readAt: z.date().nullable(),
});
export const pushEndpointBody = z
    .object({
        deviceKey: z.string().trim().min(1).max(200),
        installationSecret: z.string().regex(/^[0-9a-f]{64}$/),
        installationVersion: z.number().int().min(1).max(2147483647),
        token: z
            .string()
            .regex(/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/)
            .max(300),
    })
    .strict();
export const pushEndpointResponse = z.object({ id: z.uuid() });
export const pushEndpointRevocationBody = pushEndpointBody.pick({
    installationVersion: true,
});
const roles = ["SCHOOL_ADMIN", "PARENT", "DRIVER"] as const;

function key() {
    const raw = process.env.NOTIFICATION_TOKEN_KEY;
    if (!raw || !/^[0-9a-f]{64}$/i.test(raw)) {
        throw new ServiceUnavailableError(
            "Push endpoint encryption is not configured",
        );
    }
    return Buffer.from(raw, "hex");
}
function protect(token: string) {
    const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", key(), iv);
    const encrypted = Buffer.concat([
        cipher.update(token, "utf8"),
        cipher.final(),
    ]);
    return [iv, cipher.getAuthTag(), encrypted]
        .map((v) => v.toString("base64url"))
        .join(".");
}
export function unprotectToken(value: string) {
    const [iv, tag, body] = value
        .split(".")
        .map((v) => Buffer.from(v, "base64url"));
    const cipher = createDecipheriv("aes-256-gcm", key(), iv!);
    cipher.setAuthTag(tag!);
    return Buffer.concat([cipher.update(body!), cipher.final()]).toString(
        "utf8",
    );
}

const absenceNotificationCopy = {
    APPLIED: {
        title: "Absence applied",
        body: "The trip passenger list has been updated.",
        eventKind: "ABSENCE_APPLIED",
    },
    LATE_APPLIED: {
        title: "Late absence approved",
        body: "The school approved the late absence request and updated the trip passenger list.",
        eventKind: "ABSENCE_APPLIED",
    },
    PENDING_COORDINATOR: {
        title: "Absence awaiting coordinator review",
        body: "A late absence request needs school review. The passenger record is unchanged.",
        eventKind: "ABSENCE_PENDING_COORDINATOR",
    },
    NEEDS_CLARIFICATION: {
        title: "Absence request needs clarification",
        body: "The school requested more information before deciding this late absence request. The passenger record is unchanged.",
        eventKind: "ABSENCE_NEEDS_CLARIFICATION",
    },
    REJECTED: {
        title: "Late absence declined",
        body: "The school reviewed the late absence request and kept the current trip record unchanged.",
        eventKind: "ABSENCE_REJECTED",
    },
} as const;

export async function publishAbsenceNotification(
    db: Database,
    event: {
        schoolId: string;
        requestId: string;
        tripId: string | null;
        studentId: string;
        actorId: string;
        at: Date;
        status:
            | "APPLIED"
            | "PENDING_COORDINATOR"
            | "NEEDS_CLARIFICATION"
            | "REJECTED";
        lateDecision?: boolean;
        accountIds: string[];
    },
) {
    const copy =
        event.status === "APPLIED" && event.lateDecision
            ? absenceNotificationCopy.LATE_APPLIED
            : absenceNotificationCopy[event.status];
    const occurrenceKey =
        event.status === "NEEDS_CLARIFICATION"
            ? `absence:${event.requestId}:${event.status}:${event.at.toISOString()}`
            : `absence:${event.requestId}:${event.status}`;
    return repository.publish(
        db,
        {
            schoolId: event.schoolId,
            title: copy.title,
            body: copy.body,
            navigationKind: "ABSENCE_REQUEST",
            eventKind: copy.eventKind,
            occurredAt: event.at,
            actorId: event.actorId,
            contextTripId: event.tripId,
            contextStudentId: event.studentId,
            occurrenceKey,
            actionSnapshot: {
                requestId: event.requestId,
                tripId: event.tripId,
                status: event.status,
            },
            originAbsenceRequestId: event.requestId,
        },
        event.accountIds,
    );
}

const stopChangeNotificationCopy = {
    PENDING: {
        title: "Stop-change request submitted",
        body: "A stop-change request is awaiting coordinator review. The current trip stop is unchanged.",
        eventKind: "STOP_CHANGE_SUBMITTED",
    },
    APPROVED: {
        title: "Stop-change request approved",
        body: "The school approved the stop-change request and updated the trip passenger list.",
        eventKind: "STOP_CHANGE_APPROVED",
    },
    REJECTED: {
        title: "Stop-change request declined",
        body: "The school declined the stop-change request and kept the current trip stop unchanged.",
        eventKind: "STOP_CHANGE_REJECTED",
    },
} as const;

export async function publishStopChangeNotification(
    db: Database,
    event: {
        schoolId: string;
        requestId: string;
        tripId: string | null;
        studentId: string;
        actorId: string;
        at: Date;
        status: "PENDING" | "APPROVED" | "REJECTED";
        occurrenceKeySuffix?: string;
        accountIds: string[];
    },
) {
    const copy = stopChangeNotificationCopy[event.status];
    const occurrenceKey = event.occurrenceKeySuffix
        ? `stop-change:${event.requestId}:${event.status}:${event.occurrenceKeySuffix}`
        : `stop-change:${event.requestId}:${event.status}`;
    return repository.publish(
        db,
        {
            schoolId: event.schoolId,
            title: copy.title,
            body: copy.body,
            navigationKind: "STOP_CHANGE_REQUEST",
            eventKind: copy.eventKind,
            occurredAt: event.at,
            actorId: event.actorId,
            contextTripId: event.tripId,
            contextStudentId: event.studentId,
            occurrenceKey,
            actionSnapshot: {
                requestId: event.requestId,
                tripId: event.tripId,
                status: event.status,
            },
            originStopChangeRequestId: event.requestId,
        },
        event.accountIds,
    );
}

export const notificationService = {
    async inbox(actor: Principal, query: unknown) {
        const scoped = requireSchoolRoles(actor, roles),
            data = inboxQuery.parse(query);
        return transaction(async (db) => {
            if (
                (
                    await repository.account(
                        db,
                        scoped.schoolId,
                        scoped.accountId,
                    )
                )?.role !== scoped.role
            ) {
                throw new AuthorizationError();
            }
            const { rows, total } = await repository.inbox(
                db,
                scoped,
                data.page,
                data.limit,
            );
            return pageResult(
                rows.map((row) => ({
                    id: row.id,
                    notificationId: row.notificationId,
                    title: row.notificationIdRef.title,
                    body: row.notificationIdRef.body,
                    eventKind: row.notificationIdRef.eventKind,
                    requestId:
                        row.notificationIdRef.originAbsenceRequestId ??
                        row.notificationIdRef.originStopChangeRequestId,
                    tripId: row.notificationIdRef.contextTripId,
                    createdAt: row.createdAt,
                    readAt: row.readAt,
                })),
                total,
                data,
            );
        }, "RepeatableRead");
    },
    async read(actor: Principal, id: string) {
        const scoped = requireSchoolRoles(actor, roles);
        return transaction(async (db) => {
            if (
                (
                    await repository.account(
                        db,
                        scoped.schoolId,
                        scoped.accountId,
                    )
                )?.role !== scoped.role
            ) {
                throw new AuthorizationError();
            }
            const row = await repository.recipient(db, scoped, id);
            if (!row) {
                throw new NotFoundError("Notification not found");
            }
            await repository.markRead(db, scoped, id, new Date());
            const saved = await repository.recipient(db, scoped, id);
            if (!saved) {
                throw new NotFoundError("Notification not found");
            }
            return {
                id,
                readAt: saved.readAt,
            };
        });
    },
    async register(actor: Principal, input: unknown) {
        const scoped = requireSchoolRoles(actor, roles),
            data = pushEndpointBody.parse(input),
            tokenFingerprint = createHash("sha256")
                .update(data.token)
                .digest("hex"),
            installationSecretHash = createHash("sha256")
                .update(data.installationSecret)
                .digest("hex"),
            tokenProtected = protect(data.token);
        return transaction(async (db) => {
            await repository.lockInstallation(db, data.deviceKey);
            await repository.lockToken(db, tokenFingerprint);
            await repository.lockAccount(db, scoped.accountId);
            if (
                (
                    await repository.account(
                        db,
                        scoped.schoolId,
                        scoped.accountId,
                    )
                )?.role !== scoped.role
            ) {
                throw new AuthorizationError();
            }
            const matches = (
                await repository.tokenEndpoints(db, tokenFingerprint)
            ).filter(
                (row) =>
                    row.tokenFingerprint === tokenFingerprint ||
                    unprotectToken(row.tokenProtected) === data.token,
            );
            const existing = matches.find(
                (row) =>
                    row.schoolId === scoped.schoolId &&
                    row.accountId === scoped.accountId &&
                    row.deviceKey === data.deviceKey,
            );
            // Keep the installation's high-water mark even after revocation or token rotation.
            const latest = await repository.latestInstallation(
                db,
                data.deviceKey,
            );
            const installationEndpoints =
                await repository.installationEndpoints(db, data.deviceKey);
            // A public installation identifier is not authority to rotate or transfer it.
            // Bootstrap older installations only with the original owner's key and token.
            if (
                [...(latest ? [latest] : []), ...installationEndpoints].some(
                    (row) =>
                        row.installationSecretHash
                            ? row.installationSecretHash !==
                              installationSecretHash
                            : row.schoolId !== scoped.schoolId ||
                              row.accountId !== scoped.accountId ||
                              unprotectToken(row.tokenProtected) !== data.token,
                )
            ) {
                throw new ConflictError(
                    "Push installation changed; discard this registration",
                    "PUSH_INSTALLATION_STALE",
                );
            }
            if (
                (latest &&
                    (data.installationVersion < latest.installationVersion ||
                        (data.installationVersion ===
                            latest.installationVersion &&
                            existing?.id !== latest.id))) ||
                matches.some((row) => row.deviceKey !== data.deviceKey)
            ) {
                throw new ConflictError(
                    "Push installation changed; discard this registration",
                    "PUSH_INSTALLATION_STALE",
                );
            }
            const endpoints = [...matches, ...installationEndpoints];
            const at = new Date(
                Math.max(
                    Date.now(),
                    ...endpoints.map((row) => row.effectiveFrom.getTime() + 1),
                ),
            );
            if (!existing) {
                await repository.closeEndpoints(
                    db,
                    scoped.schoolId,
                    scoped.accountId,
                    data.deviceKey,
                    at,
                );
            }
            await repository.retireEndpoints(
                db,
                endpoints
                    .filter((row) => row.id !== existing?.id)
                    .map((row) => row.id),
                at,
            );
            if (existing) {
                await repository.versionEndpoint(
                    db,
                    existing.id,
                    data.installationVersion,
                    installationSecretHash,
                );
                if (!existing.tokenFingerprint) {
                    await repository.fingerprintEndpoint(
                        db,
                        existing.id,
                        tokenFingerprint,
                    );
                }
                return { id: existing.id };
            }
            const row = await repository.createEndpoint(db, {
                schoolId: scoped.schoolId,
                accountId: scoped.accountId,
                deviceKey: data.deviceKey,
                installationVersion: data.installationVersion,
                installationSecretHash,
                provider: "EXPO",
                tokenProtected,
                tokenFingerprint,
                effectiveFrom: at,
            });
            return { id: row.id };
        });
    },
    async revoke(actor: Principal, id: string, input: unknown) {
        const scoped = requireSchoolRoles(actor, roles),
            data = pushEndpointRevocationBody.parse(input);
        return transaction(async (db) => {
            const endpoint = await repository.ownedEndpoint(
                db,
                scoped.schoolId,
                scoped.accountId,
                id,
            );
            if (!endpoint) {
                throw new NotFoundError("Push endpoint not found");
            }
            await repository.lockInstallation(db, endpoint.deviceKey);
            if (
                (
                    await repository.account(
                        db,
                        scoped.schoolId,
                        scoped.accountId,
                    )
                )?.role !== scoped.role
            ) {
                throw new AuthorizationError();
            }
            const latest = await repository.latestInstallation(
                db,
                endpoint.deviceKey,
            );
            if (
                !latest ||
                latest.schoolId !== scoped.schoolId ||
                latest.accountId !== scoped.accountId
            ) {
                throw new NotFoundError("Push endpoint not found");
            }
            if (
                data.installationVersion < latest.installationVersion ||
                (data.installationVersion === latest.installationVersion &&
                    latest.revocationReason !== "USER_REVOKED")
            ) {
                throw new ConflictError(
                    "Push installation changed; discard this revocation",
                    "PUSH_INSTALLATION_STALE",
                );
            }
            if (data.installationVersion === latest.installationVersion) {
                return { message: "Push endpoint revoked" };
            }
            await repository.revokeEndpoint(
                db,
                scoped.schoolId,
                scoped.accountId,
                latest.id,
                endpoint.deviceKey,
                data.installationVersion,
            );
            return { message: "Push endpoint revoked" };
        });
    },
};
