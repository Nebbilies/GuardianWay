import type { Database } from "../../../config/database";
import {
    AuthorizationError,
    ValidationError,
} from "../../../errors/http-errors";
import {
    requireSchoolRoles,
    type Principal,
    type SchoolPrincipal,
} from "../../../http/principal";
import {
    requireLinkedAccount,
    readAuthenticationAccountById,
} from "../../system/accounts";
import { readSchool } from "../../system/schools";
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

export async function requireActiveDriver(
    db: Database,
    actor: SchoolPrincipal,
) {
    try {
        const account = await requireLinkedAccount(
            db,
            actor.schoolId,
            actor.accountId,
            "DRIVER",
        );
        const school = await readSchool(actor.schoolId, db, true);
        if (
            account.status !== "ACTIVE" ||
            !school ||
            school.deletedAt ||
            school.status !== "ACTIVE"
        ) {
            throw new AuthorizationError();
        }
    } catch (error) {
        if (error instanceof ValidationError) {
            throw new AuthorizationError();
        }
        throw error;
    }
}

export async function requireTripReader(db: Database, actor: SchoolPrincipal) {
    const account = await readAuthenticationAccountById(actor.accountId, db);
    const school = await readSchool(actor.schoolId, db);
    if (
        !account ||
        account.deletedAt ||
        account.status !== "ACTIVE" ||
        account.schoolId !== actor.schoolId ||
        account.role !== actor.role ||
        !school ||
        school.deletedAt ||
        school.status !== "ACTIVE"
    ) {
        throw new AuthorizationError();
    }
    return school;
}
