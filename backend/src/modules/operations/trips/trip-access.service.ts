import type { Database } from "../../../config/database";
import { AuthorizationError } from "../../../errors/http-errors";
import { requireSchoolRoles, type Principal } from "../../../http/principal";
import { driverTripRepository as repository } from "./driver-trip.repository";

export async function driverProfile(db: Database, actor: Principal) {
    const { schoolId } = requireSchoolRoles(actor, ["DRIVER"]);
    const profiles = await repository.profiles(db, schoolId, actor.accountId);
    if (profiles.length !== 1) {
        throw new AuthorizationError(
            "This account has no assigned driver profile",
        );
    }
    return profiles[0]!;
}
export async function authorizeTripDriver(
    db: Database,
    actor: Principal,
    trip: { schoolId: string; id: string },
    at = new Date(),
) {
    if (actor.role !== "DRIVER") {
        return;
    }
    const profile = await driverProfile(db, actor);
    if (
        actor.schoolId !== trip.schoolId ||
        !(await repository.owns(db, trip.schoolId, trip.id, profile.id, at))
    ) {
        throw new AuthorizationError(
            "This trip is not assigned to this driver",
        );
    }
    return profile;
}
