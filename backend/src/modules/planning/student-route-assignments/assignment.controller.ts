import type { Request, Response } from "express";
import { authenticatedActor } from "../../../middlewares/auth.middleware";
import { requestMetadata } from "../../../http/request";
import {
    assignmentParams,
    assignmentQuery,
    assignmentRoutesQuery,
} from "./assignment.contracts";
import { assignmentService } from "./assignment.service";

export async function listAssignments(req: Request, res: Response) {
    res.json(
        await assignmentService.list(
            authenticatedActor(req),
            assignmentQuery.parse(req.query),
        ),
    );
}
export async function listAssignmentRoutes(req: Request, res: Response) {
    res.json(
        await assignmentService.routes(
            authenticatedActor(req),
            assignmentRoutesQuery.parse(req.query),
        ),
    );
}
export async function assignStudent(req: Request, res: Response) {
    res.json(
        await assignmentService.assign(
            authenticatedActor(req),
            assignmentParams.parse(req.params).registrationDayId,
            req.body,
            requestMetadata(req),
        ),
    );
}
export async function unassignStudent(req: Request, res: Response) {
    res.json(
        await assignmentService.unassign(
            authenticatedActor(req),
            assignmentParams.parse(req.params).registrationDayId,
            req.body,
            requestMetadata(req),
        ),
    );
}
