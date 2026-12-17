import { z } from "zod";
import { transaction } from "../../../config/database";
import { logger } from "../../../utils/logger";
import { notificationRepository as repository } from "./notification.repository";
import { unprotectToken } from "./notification.service";

const ticketSchema = z.object({
    status: z.enum(["ok", "error"]),
    id: z.string().optional(),
    details: z.object({ error: z.string().optional() }).optional(),
});
type Ticket = z.infer<typeof ticketSchema>;
export type PushTransport = {
    send: (token: string) => Promise<Ticket>;
    receipt: (id: string) => Promise<Ticket | undefined>;
};
async function expo(path: string, body: unknown) {
    const response = await fetch(`https://exp.host/--/api/v2/push/${path}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(process.env.EXPO_ACCESS_TOKEN
                ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` }
                : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
        throw new Error("PUSH_PROVIDER_UNAVAILABLE");
    }
    return (await response.json()) as { data: unknown };
}
const transport: PushTransport = {
    async send(token) {
        // Details are available through the authenticated inbox; lock-screen pushes contain no child data.
        const value = await expo("send", {
            to: token,
            title: "GuardianWay",
            body: "You have a transport update. Open your notifications.",
            data: { screen: "notifications" },
            sound: "default",
        });
        return ticketSchema.parse(value.data);
    },
    async receipt(id) {
        const value = await expo("getReceipts", { ids: [id] });
        const receipts = z.record(z.string(), ticketSchema).parse(value.data);
        return receipts[id];
    },
};

export async function dispatchNotifications(
    provider: PushTransport = transport,
) {
    await transaction((db) => repository.expireClaims(db));
    const jobs = await transaction((db) => repository.jobs(db));
    for (const job of jobs) {
        const claimed = await transaction((db) =>
            repository.claim(db, job.recipientId, job.endpointId),
        );
        if (!claimed) {
            continue;
        }
        const sending = await transaction(async (db) => {
            await repository.lockInstallation(db, claimed.endpoint.deviceKey);
            const endpoint = await repository.sendingEndpoint(
                db,
                claimed.delivery,
            );
            if (!endpoint) {
                return null;
            }
            // Start the provider request while revoke and handoff are excluded.
            // Await its result after releasing the lock; observe failures immediately.
            return {
                response: provider
                    .send(unprotectToken(endpoint.tokenProtected))
                    .catch(() => null),
            };
        });
        if (!sending) {
            continue;
        }
        try {
            const ticket = await sending.response;
            if (!ticket) {
                throw new Error("PUSH_PROVIDER_UNAVAILABLE");
            }
            const error = ticket.details?.error;
            await transaction(async (db) => {
                const updated = await repository.updateDelivery(
                    db,
                    claimed.delivery.id,
                    {
                        status:
                            ticket.status === "ok" && ticket.id
                                ? "ACCEPTED"
                                : error === "DeviceNotRegistered" ||
                                    claimed.delivery.attemptNo >= 5
                                  ? "FAILED"
                                  : "RETRY",
                        providerMessageId: ticket.id,
                        respondedAt: new Date(),
                        errorCode:
                            error ??
                            (ticket.status === "error"
                                ? "PROVIDER_REJECTED"
                                : null),
                    },
                );
                if (updated.count === 1 && error === "DeviceNotRegistered") {
                    await repository.invalidateEndpoint(
                        db,
                        claimed.endpoint.id,
                    );
                }
            });
        } catch {
            await transaction((db) =>
                repository.updateDelivery(db, claimed.delivery.id, {
                    status:
                        claimed.delivery.attemptNo >= 5 ? "FAILED" : "RETRY",
                    respondedAt: new Date(),
                    errorCode: "PROVIDER_UNAVAILABLE",
                }),
            );
        }
    }
    const receipts = await transaction((db) => repository.receipts(db));
    for (const delivery of receipts) {
        let ticket: Ticket | undefined;
        try {
            ticket = delivery.providerMessageId
                ? await provider.receipt(delivery.providerMessageId)
                : undefined;
        } catch {
            // Only provider lookup failures enter the no-receipt/deadline path.
            ticket = undefined;
        }
        if (!ticket && Date.now() - delivery.attemptedAt.getTime() < 86400000) {
            await transaction((db) =>
                repository.updateReceipt(db, delivery.id, {
                    respondedAt: new Date(),
                }),
            );
            continue;
        }
        await transaction(async (db) => {
            const error = ticket?.details?.error;
            const updated = await repository.updateReceipt(db, delivery.id, {
                status:
                    ticket?.status === "ok"
                        ? "DELIVERED"
                        : error === "DeviceNotRegistered" ||
                            !ticket ||
                            delivery.attemptNo >= 5
                          ? "FAILED"
                          : "RETRY",
                respondedAt: new Date(),
                errorCode:
                    ticket?.status === "ok"
                        ? null
                        : (error ?? "RECEIPT_EXPIRED"),
            });
            if (updated.count === 1 && error === "DeviceNotRegistered") {
                await repository.invalidateEndpoint(db, delivery.endpointId);
            }
        });
    }
}

export function startNotificationWorker() {
    // Inbox delivery is always transactional; push requires an encryption key and registered devices.
    if (
        process.env.NODE_ENV === "test" ||
        !process.env.NOTIFICATION_TOKEN_KEY
    ) {
        return;
    }
    let active = false;
    const tick = async () => {
        if (active) {
            return;
        }
        active = true;
        try {
            await dispatchNotifications();
        } catch {
            logger.error("notification.worker.failed");
        } finally {
            active = false;
        }
    };
    const timer = setInterval(() => void tick(), 10000);
    timer.unref();
    void tick();
    return () => clearInterval(timer);
}
