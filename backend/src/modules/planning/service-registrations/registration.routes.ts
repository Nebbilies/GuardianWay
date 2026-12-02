import { Router } from "express";
import { authorize } from "../../../middlewares/authorize.middleware";
import {
    listLinkedStudents,
    listServicePoints,
    listRegistrations,
    getRegistration,
    createRegistration,
} from "./registration.controller";

export const registrationRouter = Router();
registrationRouter.get("/students", authorize(["PARENT"]), listLinkedStudents);
registrationRouter.get(
    "/service-points",
    authorize(["PARENT"]),
    listServicePoints,
);
registrationRouter.get("/", listRegistrations);
registrationRouter.get("/:id", getRegistration);
registrationRouter.post("/", authorize(["PARENT"]), createRegistration);
