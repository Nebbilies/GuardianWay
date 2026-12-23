import type { Prisma } from "@prisma/client";
import type { Database } from "../../../config/database";
import type { SchoolPrincipal } from "../../../http/principal";

export function notificationScope(
    actor: SchoolPrincipal,
    at = new Date(),
): Prisma.NotificationWhereInput {
    const base = { schoolId: actor.schoolId };
    if (actor.role === "SCHOOL_ADMIN") {
        return base;
    }
    if (actor.role === "PARENT") {
        return {
            ...base,
            contextStudentIdRef: {
                deletedAt: null,
                GuardianLinkByStudentId: {
                    some: {
                        guardianAccountId: actor.accountId,
                        effectiveFrom: { lte: at },
                        AND: [
                            {
                                OR: [
                                    { effectiveTo: null },
                                    { effectiveTo: { gt: at } },
                                ],
                            },
                            { OR: [{ canTrack: true }, { canRequest: true }] },
                        ],
                    },
                },
            },
        };
    }
    return {
        ...base,
        contextTripIdRef: {
            OR: [
                {
                    status: "PLANNED",
                    initialDriverIdRef: {
                        accountId: actor.accountId,
                        deletedAt: null,
                    },
                },
                {
                    TripAssignmentByTripId: {
                        some: {
                            driverIdRef: {
                                accountId: actor.accountId,
                                deletedAt: null,
                            },
                            effectiveFrom: { lte: at },
                            OR: [
                                { effectiveTo: null },
                                { effectiveTo: { gt: at } },
                            ],
                        },
                    },
                },
            ],
        },
    };
}

export const notificationRepository = {
    account(db: Database, schoolId: string, id: string) {
        return db.userAccount.findFirst({
            where: {
                id,
                schoolId,
                deletedAt: null,
                status: "ACTIVE",
                schoolIdRef: { deletedAt: null, status: "ACTIVE" },
            },
        });
    },
    async publish(
        db: Database,
        data: Prisma.NotificationUncheckedCreateInput,
        accountIds: string[],
    ) {
        const notification = await db.notification.create({ data });
        await db.notificationRecipient.createMany({
            data: [...new Set(accountIds)].map((accountId) => ({
                schoolId: notification.schoolId,
                notificationId: notification.id,
                accountId,
            })),
        });
        return notification;
    },
    async inbox(
        db: Database,
        actor: SchoolPrincipal,
        page: number,
        limit: number,
    ) {
        const where = {
            schoolId: actor.schoolId,
            accountId: actor.accountId,
            notificationIdRef: notificationScope(actor),
        };
        const [rows, total] = await Promise.all([
            db.notificationRecipient.findMany({
                where,
                include: { notificationIdRef: true },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                skip: (page - 1) * limit,
                take: limit,
            }),
            db.notificationRecipient.count({ where }),
        ]);
        return { rows, total };
    },
    recipient(db: Database, actor: SchoolPrincipal, id: string) {
        return db.notificationRecipient.findFirst({
            where: {
                id,
                schoolId: actor.schoolId,
                accountId: actor.accountId,
                notificationIdRef: notificationScope(actor),
            },
            include: { notificationIdRef: true },
        });
    },
    markRead(db: Database, actor: SchoolPrincipal, id: string, at: Date) {
        return db.notificationRecipient.updateMany({
            where: {
                id,
                schoolId: actor.schoolId,
                accountId: actor.accountId,
                readAt: null,
            },
            data: { readAt: at },
        });
    },
    lockAccount(db: Database, id: string) {
        return db.$queryRaw`SELECT id FROM user_account WHERE id = ${id}::uuid FOR UPDATE`;
    },
    lockToken(db: Database, fingerprint: string) {
        return db.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${fingerprint}, 0))`;
    },
    lockInstallation(db: Database, deviceKey: string) {
        return db.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${deviceKey}, 1))`;
    },
    latestInstallation(db: Database, deviceKey: string) {
        return db.pushEndpoint.findFirst({
            where: { provider: "EXPO", deviceKey },
            // Migrated legacy history shares version zero. Its active endpoint
            // supplies bootstrap proof, ahead of retired rows with older tokens.
            orderBy: [
                { installationVersion: "desc" },
                { effectiveTo: { sort: "desc", nulls: "first" } },
                { effectiveFrom: "desc" },
                { id: "desc" },
            ],
        });
    },
    installationEndpoints(db: Database, deviceKey: string) {
        return db.pushEndpoint.findMany({
            where: { provider: "EXPO", deviceKey, effectiveTo: null },
        });
    },
    versionEndpoint(
        db: Database,
        id: string,
        installationVersion: number,
        installationSecretHash: string,
    ) {
        return db.pushEndpoint.update({
            where: { id },
            data: { installationVersion, installationSecretHash },
        });
    },
    tokenEndpoints(db: Database, fingerprint: string) {
        return db.pushEndpoint.findMany({
            where: {
                provider: "EXPO",
                effectiveTo: null,
                OR: [
                    { tokenFingerprint: fingerprint },
                    { tokenFingerprint: null },
                ],
            },
        });
    },
    retireEndpoints(db: Database, ids: string[], at: Date) {
        return db.pushEndpoint.updateMany({
            where: { id: { in: ids }, effectiveTo: null },
            data: {
                effectiveTo: at,
                revocationReason: "OWNERSHIP_TRANSFERRED",
            },
        });
    },
    fingerprintEndpoint(db: Database, id: string, tokenFingerprint: string) {
        return db.pushEndpoint.update({
            where: { id },
            data: { tokenFingerprint },
        });
    },
    closeEndpoints(
        db: Database,
        schoolId: string,
        accountId: string,
        deviceKey: string,
        at: Date,
    ) {
        return db.pushEndpoint.updateMany({
            where: { schoolId, accountId, deviceKey, effectiveTo: null },
            data: { effectiveTo: at, revocationReason: "REPLACED" },
        });
    },
    createEndpoint(
        db: Database,
        data: Prisma.PushEndpointUncheckedCreateInput,
    ) {
        return db.pushEndpoint.create({ data });
    },
    ownedEndpoint(
        db: Database,
        schoolId: string,
        accountId: string,
        id: string,
    ) {
        return db.pushEndpoint.findFirst({
            where: { id, schoolId, accountId, provider: "EXPO" },
        });
    },
    async revokeEndpoint(
        db: Database,
        schoolId: string,
        accountId: string,
        id: string,
        deviceKey: string,
        installationVersion: number,
    ) {
        const count = await db.$executeRaw`
            UPDATE push_endpoint
            SET effective_to = COALESCE(effective_to,
                    GREATEST(clock_timestamp(), effective_from + interval '1 millisecond')),
                installation_version = ${installationVersion},
                revocation_reason = 'USER_REVOKED', updated_at = CURRENT_TIMESTAMP
            WHERE school_id = ${schoolId}::uuid AND account_id = ${accountId}::uuid
                AND provider = 'EXPO' AND device_key = ${deviceKey}
                AND (id = ${id}::uuid OR effective_to IS NULL)`;
        return { count };
    },
    // The recipient and endpoint rows form a durable outbox: candidates survive process restarts.
    jobs(db: Database) {
        return db.$queryRaw<{ recipientId: string; endpointId: string }[]>`
        SELECT r.id AS "recipientId", e.id AS "endpointId"
        FROM notification_recipient r JOIN notification n ON n.id=r.notification_id
        JOIN user_account a ON a.id=r.account_id AND a.school_id=r.school_id
        JOIN school s ON s.id=r.school_id
        JOIN push_endpoint e ON e.school_id=r.school_id AND e.account_id=r.account_id
        LEFT JOIN LATERAL (SELECT * FROM push_delivery WHERE recipient_id=r.id AND endpoint_id=e.id ORDER BY attempt_no DESC LIMIT 1) d ON true
        WHERE (n.origin_absence_request_id IS NOT NULL OR n.origin_stop_change_request_id IS NOT NULL)
          AND e.provider='EXPO' AND e.effective_to IS NULL
          AND a.status='ACTIVE' AND a.deleted_at IS NULL AND s.status='ACTIVE' AND s.deleted_at IS NULL
          AND (a.role='SCHOOL_ADMIN'
            OR (a.role='PARENT' AND EXISTS (SELECT 1 FROM guardian_link g JOIN student c ON c.id=g.student_id
                WHERE g.school_id=r.school_id AND g.guardian_account_id=a.id AND g.student_id=n.context_student_id
                  AND c.deleted_at IS NULL AND (g.can_request OR g.can_track)
                  AND g.effective_from<=now() AND (g.effective_to IS NULL OR g.effective_to>now())))
            OR (a.role='DRIVER' AND EXISTS (SELECT 1 FROM trip t WHERE t.id=n.context_trip_id AND
                ((t.status='PLANNED' AND EXISTS (SELECT 1 FROM driver_profile p WHERE p.id=t.initial_driver_id AND p.account_id=a.id AND p.deleted_at IS NULL))
                 OR EXISTS (SELECT 1 FROM trip_assignment ta JOIN driver_profile p ON p.id=ta.driver_id
                    WHERE ta.trip_id=t.id AND p.account_id=a.id AND p.deleted_at IS NULL
                      AND ta.effective_from<=now() AND (ta.effective_to IS NULL OR ta.effective_to>now()))))))
          AND e.effective_from <= r.created_at AND r.created_at > now() - interval '24 hours'
          AND (d.id IS NULL OR (d.attempt_no < 5 AND
            ((d.status='RETRY' AND d.attempted_at < now() - make_interval(secs => LEAST(3600, 30 * power(2,d.attempt_no)::int)))
            OR (d.status='SENDING' AND d.attempted_at < now() - interval '1 minute'))))
        ORDER BY r.created_at, r.id LIMIT 50`;
    },
    async claim(db: Database, recipientId: string, endpointId: string) {
        await db.$queryRaw`SELECT id FROM notification_recipient WHERE id=${recipientId}::uuid FOR UPDATE`;
        const [recipient, endpoint, last] = await Promise.all([
            db.notificationRecipient.findUnique({
                where: { id: recipientId },
                include: { notificationIdRef: true, accountIdRef: true },
            }),
            db.pushEndpoint.findUnique({ where: { id: endpointId } }),
            db.pushDelivery.findFirst({
                where: { recipientId, endpointId },
                orderBy: { attemptNo: "desc" },
            }),
        ]);
        if (
            !recipient ||
            !endpoint ||
            recipient.createdAt.getTime() <= Date.now() - 86400000 ||
            endpoint.effectiveFrom > recipient.createdAt ||
            endpoint.effectiveTo ||
            endpoint.accountId !== recipient.accountId ||
            endpoint.schoolId !== recipient.schoolId
        ) {
            return null;
        }
        if (
            last &&
            !(
                last.attemptNo < 5 &&
                ((last.status === "RETRY" &&
                    Date.now() - last.attemptedAt.getTime() >
                        Math.min(3600000, 30000 * 2 ** last.attemptNo)) ||
                    (last.status === "SENDING" &&
                        Date.now() - last.attemptedAt.getTime() > 60000))
            )
        ) {
            return null;
        }
        const account = recipient.accountIdRef;
        if (
            !["PARENT", "DRIVER", "SCHOOL_ADMIN"].includes(account.role) ||
            !(await this.account(db, recipient.schoolId, account.id))
        ) {
            return null;
        }
        const actor = {
            kind: "school",
            schoolId: recipient.schoolId,
            accountId: account.id,
            role: account.role,
        } as SchoolPrincipal;
        if (!(await this.recipient(db, actor, recipientId))) {
            return null;
        }
        const at = new Date();
        if (recipient.createdAt.getTime() <= at.getTime() - 86400000) {
            return null;
        }
        const delivery = await db.pushDelivery.create({
            data: {
                schoolId: recipient.schoolId,
                recipientId,
                endpointId,
                attemptNo: (last?.attemptNo ?? 0) + 1,
                attemptedAt: at,
                status: "SENDING",
            },
        });
        return {
            delivery,
            endpoint,
            notification: recipient.notificationIdRef,
        };
    },
    async sendingEndpoint(
        db: Database,
        delivery: {
            id: string;
            recipientId: string;
            endpointId: string;
            attemptNo: number;
        },
    ) {
        await db.$queryRaw`
            SELECT d.id FROM push_delivery d
            JOIN notification_recipient r ON r.id = d.recipient_id
            WHERE d.id = ${delivery.id}::uuid FOR UPDATE OF r, d`;
        const recipient = await db.notificationRecipient.findUnique({
            where: { id: delivery.recipientId },
            include: { accountIdRef: true },
        });
        const account = recipient?.accountIdRef;
        if (
            !recipient ||
            !account ||
            !["PARENT", "DRIVER", "SCHOOL_ADMIN"].includes(account.role) ||
            !(await notificationRepository.account(
                db,
                recipient.schoolId,
                account.id,
            ))
        ) {
            return null;
        }
        const actor = {
            kind: "school",
            schoolId: recipient.schoolId,
            accountId: account.id,
            role: account.role,
        } as SchoolPrincipal;
        if (
            !(await notificationRepository.recipient(
                db,
                actor,
                delivery.recipientId,
            ))
        ) {
            return null;
        }
        return db.pushEndpoint.findFirst({
            where: {
                id: delivery.endpointId,
                effectiveTo: null,
                PushDeliveryByEndpointId: {
                    some: {
                        id: delivery.id,
                        status: "SENDING",
                        attemptedAt: { gt: new Date(Date.now() - 60000) },
                    },
                    none: {
                        recipientId: delivery.recipientId,
                        attemptNo: { gt: delivery.attemptNo },
                    },
                },
            },
        });
    },
    updateDelivery(
        db: Database,
        id: string,
        data: Prisma.PushDeliveryUpdateManyMutationInput,
    ) {
        return db.pushDelivery.updateMany({
            where: { id, status: "SENDING" },
            data,
        });
    },
    updateReceipt(
        db: Database,
        id: string,
        data: Prisma.PushDeliveryUpdateManyMutationInput,
    ) {
        return db.pushDelivery.updateMany({
            where: { id, status: "ACCEPTED" },
            data,
        });
    },
    expireClaims(db: Database) {
        return db.pushDelivery.updateMany({
            where: {
                status: "SENDING",
                attemptNo: { gte: 5 },
                attemptedAt: { lt: new Date(Date.now() - 60000) },
            },
            data: {
                status: "FAILED",
                errorCode: "CLAIM_EXPIRED",
                respondedAt: new Date(),
            },
        });
    },
    receipts(db: Database) {
        return db.pushDelivery.findMany({
            where: {
                status: "ACCEPTED",
                attemptedAt: { lt: new Date(Date.now() - 15 * 60000) },
                OR: [
                    { respondedAt: null },
                    { respondedAt: { lt: new Date(Date.now() - 15 * 60000) } },
                ],
            },
            orderBy: { attemptedAt: "asc" },
            take: 50,
        });
    },
    async invalidateEndpoint(db: Database, id: string) {
        const count = await db.$executeRaw`
            UPDATE push_endpoint
            SET effective_to = GREATEST(clock_timestamp(), effective_from + interval '1 millisecond'),
                revocation_reason = 'DEVICE_NOT_REGISTERED', updated_at = CURRENT_TIMESTAMP
            WHERE id = ${id}::uuid AND effective_to IS NULL`;
        return { count };
    },
};
