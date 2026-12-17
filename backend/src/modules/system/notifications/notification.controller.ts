import type { Request, Response } from "express";
import { authenticatedActor } from "../../../middlewares/auth.middleware";
import { idParams } from "../../../http/normalization";
import { notificationService } from "./notification.service";
export async function inbox(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await notificationService.inbox(authenticatedActor(req), req.query),
    );
}
export async function read(req: Request, res: Response) {
    res.json(
        await notificationService.read(
            authenticatedActor(req),
            idParams.parse(req.params).id,
        ),
    );
}
export async function register(req: Request, res: Response) {
    res.status(201).json(
        await notificationService.register(authenticatedActor(req), req.body),
    );
}
export async function revoke(req: Request, res: Response) {
    res.json(
        await notificationService.revoke(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
        ),
    );
}
