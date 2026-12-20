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
    reconciliation,
    complete,
    absence,
    pendingAbsences,
    absenceDetail,
    listParentAbsences,
} from "./trip.controller";
import { authorize } from "../../../middlewares/authorize.middleware";
export const tripRouter = Router();
export const absenceRouter = Router();
absenceRouter.post("/", authorize(["PARENT"]), absence);
absenceRouter.get("/", authorize(["PARENT"]), listParentAbsences);
absenceRouter.get("/pending", authorize(["SCHOOL_ADMIN"]), pendingAbsences);
absenceRouter.get("/:id", authorize(["SCHOOL_ADMIN", "PARENT"]), absenceDetail);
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
