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
} from "./trip.controller";
import { authorize } from "../../../middlewares/authorize.middleware";
export const tripRouter = Router();
tripRouter.get("/", authorize(["SCHOOL_ADMIN", "DRIVER"]), list);
tripRouter.get("/:id", authorize(["SCHOOL_ADMIN", "DRIVER"]), get);
tripRouter.post("/:id/start", authorize(["DRIVER"]), start);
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
