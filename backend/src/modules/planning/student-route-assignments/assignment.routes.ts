import { Router } from "express";
import {
    listAssignments,
    listAssignmentRoutes,
    assignStudent,
    unassignStudent,
} from "./assignment.controller";

export const assignmentRouter = Router();
assignmentRouter.get("/", listAssignments);
assignmentRouter.get("/routes", listAssignmentRoutes);
assignmentRouter.put("/:registrationDayId", assignStudent);
assignmentRouter.post("/:registrationDayId/unassign", unassignStudent);
