import { Router } from "express";
import { authorize } from "../../../middlewares/authorize.middleware";
import { inbox, read, register, revoke } from "./notification.controller";
export const notificationRouter = Router();
notificationRouter.use(authorize(["SCHOOL_ADMIN", "PARENT", "DRIVER"]));
notificationRouter.get("/", inbox);
notificationRouter.post("/:id/read", read);
notificationRouter.post("/push-endpoints", register);
notificationRouter.delete("/push-endpoints/:id", revoke);
