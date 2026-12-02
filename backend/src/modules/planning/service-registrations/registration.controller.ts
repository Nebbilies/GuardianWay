import type { Request, Response } from "express";
import { authenticatedActor } from "../../../middlewares/auth.middleware";
import { requestMetadata } from "../../../http/request";
import { idParams } from "../../../http/normalization";
import { registrationQuery } from "./registration.contracts";
import { registrationService } from "./registration.service";

export async function listLinkedStudents(req: Request, res: Response) {
    res.json(
        await registrationService.listLinkedStudents(authenticatedActor(req)),
    );
}

export async function listServicePoints(req: Request, res: Response) {
    res.json(
        await registrationService.listServicePoints(authenticatedActor(req)),
    );
}

export async function listRegistrations(req: Request, res: Response) {
    res.json(
        await registrationService.list(
            authenticatedActor(req),
            registrationQuery.parse(req.query),
        ),
    );
}

export async function getRegistration(req: Request, res: Response) {
    res.json(
        await registrationService.get(
            authenticatedActor(req),
            idParams.parse(req.params).id,
        ),
    );
}

export async function createRegistration(req: Request, res: Response) {
    res.status(201).json(
        await registrationService.create(
            authenticatedActor(req),
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function approveRegistration(req: Request, res: Response) {
    res.json(
        await registrationService.approve(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function rejectRegistration(req: Request, res: Response) {
    res.json(
        await registrationService.reject(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}
