import { Router } from "express";
import { z } from "zod";
import { authenticatedActor } from "../../../middlewares/auth.middleware";
import { listTripTracking, readTripTracking } from "./trip-tracking.service";

const tripParams = z.object({ tripId: z.uuid().toLowerCase() });

export const tripTrackingRouter = Router();

tripTrackingRouter.get("/", async (req, res) => {
    res.set("Cache-Control", "no-store").json(
        await listTripTracking(authenticatedActor(req), req.query),
    );
});

tripTrackingRouter.get("/:tripId", async (req, res) => {
    res.set("Cache-Control", "no-store").json(
        await readTripTracking(
            authenticatedActor(req),
            tripParams.parse(req.params).tripId,
            req.query,
        ),
    );
});
