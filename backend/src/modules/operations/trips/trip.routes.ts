import { Router } from "express";
import {
    list,
    get,
    create,
    update,
    cancel,
    passengers,
    regeneratePassengers,
} from "./trip.controller";
import { authorize } from "../../../middlewares/authorize.middleware";
export const tripRouter = Router();
tripRouter.get(
    "/:id/passengers",
    authorize(["SCHOOL_ADMIN", "DRIVER"]),
    passengers,
);
tripRouter.use(authorize(["SCHOOL_ADMIN"]));
tripRouter.post("/:id/passengers/regenerate", regeneratePassengers);
tripRouter.get("/", list);
tripRouter.get("/:id", get);
tripRouter.post("/", create);
tripRouter.patch("/:id", update);
tripRouter.post("/:id/cancel", cancel);
