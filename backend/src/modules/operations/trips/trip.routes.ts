import { Router } from "express";
import {
    list,
    get,
    create,
    update,
    cancel,
    passengers,
    regeneratePassengers,
    start,
    manualAttendance,
    recordGpsPosition,
    reconciliation,
    complete,
    absence,
    listParentAbsences,
    pendingAbsences,
    absenceDetail,
    approveAbsence,
    rejectAbsence,
    clarifyAbsence,
    createStopChange,
    getStopChanges,
    getStopChangeContext,
    getStopChangeDetail,
    approveStopChangeRequest,
    rejectStopChangeRequest,
} from "./trip.controller";
import { authorize } from "../../../middlewares/authorize.middleware";
export const tripRouter = Router();
export const absenceRouter = Router();
export const stopChangeRouter = Router();
stopChangeRouter.post("/", authorize(["PARENT"]), createStopChange);
stopChangeRouter.get("/context", authorize(["PARENT"]), getStopChangeContext);
stopChangeRouter.get(
    "/",
    authorize(["SCHOOL_ADMIN", "PARENT"]),
    getStopChanges,
);
stopChangeRouter.get(
    "/:id",
    authorize(["SCHOOL_ADMIN", "PARENT"]),
    getStopChangeDetail,
);
stopChangeRouter.post(
    "/:id/approve",
    authorize(["SCHOOL_ADMIN"]),
    approveStopChangeRequest,
);
stopChangeRouter.post(
    "/:id/reject",
    authorize(["SCHOOL_ADMIN"]),
    rejectStopChangeRequest,
);
absenceRouter.post("/", authorize(["PARENT"]), absence);
absenceRouter.get("/", authorize(["PARENT"]), listParentAbsences);
absenceRouter.get("/pending", authorize(["SCHOOL_ADMIN"]), pendingAbsences);
absenceRouter.get("/:id", authorize(["SCHOOL_ADMIN", "PARENT"]), absenceDetail);
absenceRouter.post("/:id/approve", authorize(["SCHOOL_ADMIN"]), approveAbsence);
absenceRouter.post("/:id/reject", authorize(["SCHOOL_ADMIN"]), rejectAbsence);
absenceRouter.post("/:id/clarify", authorize(["SCHOOL_ADMIN"]), clarifyAbsence);
tripRouter.get("/", authorize(["SCHOOL_ADMIN", "DRIVER"]), list);
tripRouter.get("/:id", authorize(["SCHOOL_ADMIN", "DRIVER"]), get);
tripRouter.post("/:id/start", authorize(["DRIVER"]), start);
tripRouter.get(
    "/:id/reconciliation",
    authorize(["SCHOOL_ADMIN", "DRIVER"]),
    reconciliation,
);
tripRouter.post("/:id/complete", authorize(["DRIVER"]), complete);
tripRouter.post(
    "/:id/attendance/manual",
    authorize(["DRIVER"]),
    manualAttendance,
);
tripRouter.post("/:id/gps-positions", authorize(["DRIVER"]), recordGpsPosition);
tripRouter.get(
    "/:id/passengers",
    authorize(["SCHOOL_ADMIN", "DRIVER"]),
    passengers,
);
tripRouter.use(authorize(["SCHOOL_ADMIN"]));
tripRouter.post("/:id/passengers/regenerate", regeneratePassengers);
tripRouter.post("/", create);
tripRouter.patch("/:id", update);
tripRouter.post("/:id/cancel", cancel);
