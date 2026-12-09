import type {
  AssignmentInput,
  AssignmentList,
} from "../../frontend/src/modules/planning/route-plans/assignment-contracts";

const id = (value: number) =>
  `f0300000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const plan = {
  id: id(1),
  direction: "PICKUP" as const,
  versionNo: 1,
  referenceDate: "2026-11-23",
  effectiveFrom: "2026-11-16",
  effectiveTo: "2026-11-30",
};
const approvedStop = { id: id(2), code: "TRUNG-TAM", name: "Điểm trung tâm" };
const point = {
  id: id(3),
  stopId: approvedStop.id,
  name: approvedStop.name,
  sequenceNo: 1,
  plannedTime: "07:00",
};
const routes = [
  {
    id: id(4),
    routeCode: "DON01",
    label: "Đón trung tâm",
    capacity: 1,
    assignedCount: 0,
    stops: [point],
    trips: [],
  },
  {
    id: id(5),
    routeCode: "DON02",
    label: "Đón phía Bắc",
    capacity: 1,
    assignedCount: 1,
    stops: [{ ...point, id: id(6) }],
    trips: [],
  },
  {
    id: id(7),
    routeCode: "DON03",
    label: "Tuyến ngoại ô",
    capacity: 8,
    assignedCount: 0,
    stops: [{ ...point, id: id(8), stopId: id(9), name: "Điểm khác" }],
    trips: [],
  },
];
const rows: AssignmentList["data"] = [
  {
    registrationDayId: id(10),
    student: { id: id(11), code: "HS01", name: "An Minh" },
    approvedStop,
    assignment: null,
    trips: [],
  },
  {
    registrationDayId: id(12),
    student: { id: id(13), code: "HS02", name: "Thu Linh" },
    approvedStop: { id: id(14), code: "CONG-VIEN", name: "Điểm công viên" },
    assignment: null,
    trips: [],
  },
];

export function createAssignmentFixture() {
  const state = structuredClone(rows);
  let nextId = 100;
  const source = {
    async list(
      _id: string,
      serviceDate: string,
      page: number,
    ): Promise<AssignmentList> {
      const data = serviceDate === plan.referenceDate ? state : [];
      return structuredClone({
        plan,
        serviceDate,
        data,
        routes: routes.map((route) => ({
          ...route,
          assignedCount:
            route.assignedCount +
            data.filter((row) => row.assignment?.routeId === route.id).length,
        })),
        metadata: {
          currentPage: page,
          isFirstPage: true,
          isLastPage: true,
          nextPage: null,
          previousPage: null,
          pageCount: data.length ? 1 : 0,
          totalCount: data.length,
        },
      });
    },
    async save(_id: string, registrationDayId: string, input: AssignmentInput) {
      const row = state.find(
        (item) => item.registrationDayId === registrationDayId,
      );
      if (!row || (row.assignment?.id ?? null) !== input.expectedAssignmentId)
        throw new Error("Bố trí mẫu đã thay đổi.");
      const route = routes.find((item) => item.id === input.target?.routeId);
      const stop = route?.stops.find(
        (item) =>
          item.id === input.target?.plannedStopId &&
          item.stopId === row.approvedStop.id,
      );
      if (input.target && (!route || !stop))
        throw new Error("Điểm mẫu không phù hợp.");
      row.assignment =
        route && stop
          ? {
              id: id(nextId++),
              planVersionId: plan.id,
              versionNo: plan.versionNo,
              routeId: route.id,
              plannedStopId: stop.id,
              route: {
                id: route.id,
                routeCode: route.routeCode,
                label: route.label,
              },
              point: stop,
              estimatedRideSeconds: 1500,
            }
          : null;
      return { assignment: row.assignment };
    },
  };
  return { plan, source };
}
