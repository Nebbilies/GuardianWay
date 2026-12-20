import { transaction, type Database } from "../../../config/database";
import { NotFoundError } from "../../../errors/http-errors";
import {
    requireSchoolRoles,
    type Principal,
    type SchoolPrincipal,
} from "../../../http/principal";
import { dateText } from "../../../utils/school-time";
import { requireTripReader } from "./trip-access.service";
import {
    resultPage,
    resultStudentsQuery,
    tripResultsQuery,
    resultTrip,
} from "./trip-results.contracts";
import { assignmentSegment } from "./trip-results.movements";
import { savedClose, studentResult } from "./trip-results.projection";
import * as repository from "./trip-results.repository";

async function authorizeFilters(
    db: Database,
    actor: SchoolPrincipal,
    tripId?: string,
    studentId?: string,
) {
    const school = await requireTripReader(db, actor);
    if (tripId) {
        if (!(await repository.visibleTrip(db, actor, tripId, studentId))) {
            throw new NotFoundError();
        }
    } else if (
        studentId &&
        !(await repository.visibleStudent(db, actor, studentId))
    ) {
        throw new NotFoundError();
    }
    return school.timezone;
}

export function listTripResults(principal: Principal, filters: unknown) {
    const actor = requireSchoolRoles(principal, ["PARENT", "SCHOOL_ADMIN"]);
    const query = tripResultsQuery.parse(filters);
    return transaction(async (db) => {
        const timezone = await authorizeFilters(
            db,
            actor,
            query.tripId,
            query.studentId,
        );
        const { ids, total } = await repository.tripKeys(db, actor, query);
        const trips = await repository.tripsById(db, actor.schoolId, ids);
        const assignments =
            actor.role === "SCHOOL_ADMIN"
                ? await repository.tripAssignments(db, actor.schoolId, ids)
                : null;
        const data = trips.map((t) =>
            resultTrip.parse({
                id: t.id,
                serviceDate: dateText(t.serviceDate),
                direction: t.direction,
                status: t.status,
                plannedStartAt: t.plannedStartAt.toISOString(),
                plannedVehicleId: t.initialVehicleId,
                plannedVehicleCode: t.initialVehicleIdRef?.code ?? null,
                startedAt: t.startedAt?.toISOString() ?? null,
                completedAt: t.completedAt?.toISOString() ?? null,
                cancelledAt: t.cancelledAt?.toISOString() ?? null,
                manifestPreparedAt:
                    t.passengerManifestPreparedAt?.toISOString() ?? null,
                closeCheck: savedClose(t),
                assignments:
                    assignments
                        ?.filter((a) => a.tripId === t.id)
                        .map((a) => assignmentSegment(a, true)) ?? null,
            }),
        );
        return resultPage(data, total, query, timezone);
    }, "RepeatableRead");
}

export function readResultStudents(
    principal: Principal,
    tripId: string,
    filters: unknown,
) {
    const actor = requireSchoolRoles(principal, ["PARENT", "SCHOOL_ADMIN"]);
    const query = resultStudentsQuery.parse(filters);
    return transaction(async (db) => {
        const timezone = await authorizeFilters(
            db,
            actor,
            tripId,
            query.studentId,
        );
        const { ids, total } = await repository.studentKeys(
            db,
            actor,
            tripId,
            query,
        );
        if (!ids.length) {
            return resultPage([], total, query, timezone);
        }
        const [trip] = await repository.tripsById(db, actor.schoolId, [tripId]);
        if (!trip) {
            throw new NotFoundError();
        }
        const evidence = await repository.studentEvidence(
            db,
            actor,
            tripId,
            ids,
            trip.closedReconciliationIdRef?.id,
        );
        return resultPage(
            evidence.students.map((s) =>
                studentResult(
                    trip,
                    s,
                    evidence,
                    !!query.studentId,
                    actor.role === "SCHOOL_ADMIN",
                ),
            ),
            total,
            query,
            timezone,
        );
    }, "RepeatableRead");
}
