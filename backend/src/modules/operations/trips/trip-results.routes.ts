import { Router } from "express";
import { z } from "zod";
import { authenticatedActor } from "../../../middlewares/auth.middleware";
import { listTripResults, readResultStudents } from "./trip-results.service";

const tripParams = z.object({ tripId: z.uuid() });
export const tripResultsRouter = Router();
tripResultsRouter.get("/", async (req, res) => {
    res.set("Cache-Control", "no-store").json(
        await listTripResults(authenticatedActor(req), req.query),
    );
});
tripResultsRouter.get("/:tripId/students", async (req, res) => {
    res.set("Cache-Control", "no-store").json(
        await readResultStudents(
            authenticatedActor(req),
            tripParams.parse(req.params).tripId,
            req.query,
        ),
    );
});
