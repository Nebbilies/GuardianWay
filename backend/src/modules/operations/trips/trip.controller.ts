import type { Request, Response } from "express";
import { authenticatedActor } from "../../../middlewares/auth.middleware";
import { requestMetadata } from "../../../http/request";
import { idParams } from "../../../http/normalization";
import { tripQuery } from "./trip.contracts";
import { stopChangeIdParams } from "./stop-change.contracts";
import { tripService } from "./trip.service";
import { manifestService } from "./manifest.service";
import { driverTripService } from "./driver-trip.service";
import { attendanceService } from "./attendance.service";
import { gpsService } from "./gps.service";
import { reconciliationService } from "./reconciliation.service";
import {
    submitAbsence,
    absenceQueue,
    readAbsence,
    parentAbsences,
    approveLateAbsence,
    rejectLateAbsence,
    clarifyLateAbsence,
} from "./absence.service";
import {
    submitStopChange,
    listStopChanges,
    readStopChange,
    readStopChangeContext,
    approveStopChange,
    rejectStopChange,
} from "./stop-change.service";

export async function createStopChange(req: Request, res: Response) {
    const result = await submitStopChange(
        authenticatedActor(req),
        req.body,
        requestMetadata(req),
    );
    res.status(result.created ? 201 : 200).json(result.data);
}

export async function getStopChanges(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await listStopChanges(authenticatedActor(req), req.query),
    );
}

export async function getStopChangeContext(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await readStopChangeContext(authenticatedActor(req), req.query),
    );
}

export async function getStopChangeDetail(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await readStopChange(
            authenticatedActor(req),
            stopChangeIdParams.parse(req.params).id,
        ),
    );
}

export async function approveStopChangeRequest(req: Request, res: Response) {
    res.json(
        await approveStopChange(
            authenticatedActor(req),
            stopChangeIdParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function rejectStopChangeRequest(req: Request, res: Response) {
    res.json(
        await rejectStopChange(
            authenticatedActor(req),
            stopChangeIdParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function listParentAbsences(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await parentAbsences(authenticatedActor(req), req.query),
    );
}

export async function pendingAbsences(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await absenceQueue(authenticatedActor(req), req.query),
    );
}
export async function absenceDetail(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await readAbsence(
            authenticatedActor(req),
            idParams.parse(req.params).id,
        ),
    );
}

export async function absence(req: Request, res: Response) {
    res.status(201).json(
        await submitAbsence(
            authenticatedActor(req),
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function approveAbsence(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await approveLateAbsence(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function rejectAbsence(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await rejectLateAbsence(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function clarifyAbsence(req: Request, res: Response) {
    res.set("Cache-Control", "no-store").json(
        await clarifyLateAbsence(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function reconciliation(req: Request, res: Response) {
    res.set("Cache-Control", "no-store");
    res.json(
        await reconciliationService.get(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.query,
        ),
    );
}

export async function complete(req: Request, res: Response) {
    res.json(
        await reconciliationService.complete(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function manualAttendance(req: Request, res: Response) {
    res.json(
        await attendanceService.manual(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}

export async function recordGpsPosition(req: Request, res: Response) {
    const result = await gpsService.recordPosition(
        authenticatedActor(req),
        idParams.parse(req.params).id,
        req.body,
    );
    res.set("Cache-Control", "no-store")
        .status(result.status)
        .json(result.body);
}

export async function start(req: Request, res: Response) {
    res.json(
        await driverTripService.start(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}
export async function passengers(req: Request, res: Response) {
    res.json(
        await manifestService.get(
            authenticatedActor(req),
            idParams.parse(req.params).id,
        ),
    );
}
export async function regeneratePassengers(req: Request, res: Response) {
    res.json(
        await manifestService.regenerate(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}
export async function list(req: Request, res: Response) {
    const actor = authenticatedActor(req);
    res.json(
        actor.role === "DRIVER"
            ? await driverTripService.list(actor, req.query)
            : await tripService.list(actor, tripQuery.parse(req.query)),
    );
}
export async function get(req: Request, res: Response) {
    const actor = authenticatedActor(req);
    res.json(
        actor.role === "DRIVER"
            ? await driverTripService.get(actor, idParams.parse(req.params).id)
            : await tripService.get(actor, idParams.parse(req.params).id),
    );
}
export async function create(req: Request, res: Response) {
    res.status(201).json(
        await tripService.create(
            authenticatedActor(req),
            req.body,
            requestMetadata(req),
        ),
    );
}
export async function update(req: Request, res: Response) {
    res.json(
        await tripService.update(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}
export async function cancel(req: Request, res: Response) {
    res.json(
        await tripService.cancel(
            authenticatedActor(req),
            idParams.parse(req.params).id,
            req.body,
            requestMetadata(req),
        ),
    );
}
