# BL-043 — Road distance and travel time matrix

The [travel-matrix module](../backend/src/modules/planning/travel-matrix/index.ts)
provides directed costs for the school and selected service stops. It uses the
BL-007 stop catalog and owns a provisional v1 contract independent of BL-034.
It adds no HTTP route, migration or writes. Manual planning works without OSRM.

## Call from a planning service

Use the authenticated school scope and keep the registration-day mapping in
the caller. Take the snapshot in a short read transaction. Release the
transaction before contacting the provider.

```ts
import { transaction } from "../../../config/database";
import { requireSchoolAdmin, type Principal } from "../../../http/principal";
import { listApprovedDemands } from "../service-registrations";
import {
    prepareMatrixInput,
    buildTravelMatrix,
    matrixLimits,
    osrmProvider,
} from "../travel-matrix";

async function planningCosts(
    actor: Principal,
    schoolStopId: string,
    filter: { serviceDate: string; direction: "PICKUP" | "DROPOFF" },
    signal?: AbortSignal,
) {
    const { schoolId } = requireSchoolAdmin(actor);
    const limits = matrixLimits();
    const { demands, prepared } = await transaction(async (db) => {
        const demands = await listApprovedDemands(schoolId, filter, db);
        const prepared = await prepareMatrixInput(db, schoolId, {
            direction: filter.direction,
            schoolStopId,
            serviceStopIds: demands.map((day) => day.approvedStopId),
        }, limits);
        return { demands, prepared };
    }, "RepeatableRead");
    const matrix = await buildTravelMatrix(prepared, osrmProvider, limits, signal);
    return { demands, prepared, matrix };
}
```

`prepareMatrixInput` requires one explicit school stop and at least one service
stop. It checks current active, undeleted records in the school, stop kinds,
direction and finite coordinates. It normalizes UUIDs, deduplicates by ID and
sorts service IDs after the school. Two children sharing a stop still have
two demands. Historical approval snapshots remain untouched.

`buildTravelMatrix(prepared)` uses the configured OSRM adapter by default.
An injected `TravelMatrixProvider` receives only the ordered coordinates,
request signal and byte limits. Test doubles use source `TEST_ONLY`.
The application logs the source, counts, elapsed milliseconds and outcome.
The OSRM request path contains coordinates. Disable or redact request-path
logging at OSRM and any intervening proxy.

## Matrix v1 and solver hand-off

`travelMatrixV1Schema` validates the entire result. In this synthetic example
the school has index 0. Row `i` and column `j` mean travel from `stopOrder[i]`
to `stopOrder[j]`, independent of the trip direction.

```json
{
  "schemaVersion": 1,
  "source": "TEST_ONLY",
  "distanceUnit": "metres",
  "durationUnit": "seconds",
  "stopOrder": [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000003"
  ],
  "distanceMetres": [[0, 1200, 1700], [1450, 0, 620], [1900, 790, 0]],
  "durationSeconds": [[0, 180, 245], [210, 0, 100], [270, 115, 0]]
}
```

The trip 1 → 2 → 0 costs 2,520 metres and 370 seconds. The reverse costs
2,490 metres and 360 seconds. Preserve fractional metres and round positive
seconds up once per leg. Both arrays must be square with zero diagonals.
The service permits a zero leg between different IDs only if both metrics
are zero and their input coordinates coincide. Disconnected legs fail the
whole calculation. The service never estimates missing road costs.

BL-034 can reuse the public schema and [contract fixtures](../backend/src/modules/planning/travel-matrix/matrix.contracts.spec.ts)
for BM-012. Translate differences in solver representation at that boundary.
BL-013 should compare the saved stop IDs, coordinates, kinds, direction flags
and approved demand against a fresh read before saving a draft. Recompute if
they changed. Dwell, waiting, service hours, ride-time warnings, route order,
feasibility and persistence belong to the solver workflow.

## OSRM configuration

Set these variables in the backend process. See [backend/.env.example](../backend/.env.example).
The two OSRM settings are required when calling the adapter. The numeric
defaults below are configurable technical limits, independent of school policy.

| Setting | Default or example | Meaning |
| --- | --- | --- |
| `OSRM_BASE_URL` | Example `http://127.0.0.1:5000` | Private HTTP(S) endpoint reachable by the backend. A path prefix is allowed. Exclude user info, query strings and fragments. |
| `OSRM_PROFILE` | Example `driving` | Profile segment of the request URL. Verify the profile used to prepare the road graph. |
| `MATRIX_MAX_INPUT_IDS` | 1,000 | Raw service IDs before deduplication |
| `MATRIX_MAX_STOPS` | 100 | Unique points including the school |
| `MATRIX_MAX_CELLS` | 10,000 | N × N directed cells per metric |
| `MATRIX_MAX_URL_BYTES` | 8,192 | Encoded request URL |
| `MATRIX_MAX_RESPONSE_BYTES` | 1,048,576 | Declared and streamed response size |
| `MATRIX_TIMEOUT_MS` | 5,000 | Provider deadline in milliseconds |

Provision a [self-hosted OSRM instance](https://github.com/Project-OSRM/osrm-backend#using-docker)
with a road extract covering the service region. Record the extract date,
engine version, profile and table size allowed by the server. Check the
profile against local vehicle restrictions before operational use. The
[Table API](https://project-osrm.org/docs/v5.24.0/api/#table-service) supplies
the distance along the fastest path and its duration. Treat these as profile
estimates. The adapter supplies no departure time or live traffic feed.

The adapter uses one `GET /table/v1/{profile}/{coordinates}?annotations=duration,distance`
request with six-decimal longitude,latitude pairs. It checks that the returned
waypoint axes agree and each snapped position fits its reported displacement,
allowing one metre plus one percent for coordinate precision. This is an
ordering check. It sets no school-specific maximum snap distance. Inspect
representative snapped stops when validating coverage. Redirects and
estimated fallback cells are rejected. There is no automatic retry or batching.

## Failures

Handle `TravelMatrixError` by its `code`, safe `message`, `retryable` and
optional `details`. Stop before solving or saving a draft. A failed routing
request leaves plan feasibility unknown.

| Code | Recovery |
| --- | --- |
| `MATRIX_INPUT_INVALID` | Correct the selection, direction or stop coordinates. Missing and foreign stops share this error. |
| `MATRIX_LIMIT_EXCEEDED` | Review the requested size and configured limits. Local checks include `resource`, `requested` and `limit` in `details`. |
| `MATRIX_NO_ROAD_DATA` | Check map coverage and the profile for a missing road segment or table. |
| `MATRIX_PAIR_UNREACHABLE` | Review the directed pair in `details.fromStopId` and `details.toStopId`. |
| `MATRIX_RESPONSE_INVALID` | Inspect the provider protocol, matrix shape, units and costs. |
| `MATRIX_PROVIDER_CONFIG` | Correct the endpoint, profile, access or limit settings. |
| `MATRIX_CANCELLED` | The caller cancelled the operation. Discard the result. |
| `MATRIX_TIMEOUT` | Retry later with a new deadline. |
| `MATRIX_PROVIDER_UNAVAILABLE` | Retry later after transport errors, throttling or transient outages. |

Only timeout and provider-unavailable errors are retryable. Do not expose
provider response bodies or coordinates in a client-facing error.

## Verification

Run from `backend/` with workspace dependencies installed. The integration
suite uses disposable PostgreSQL/TimescaleDB/PostGIS and Redis containers.
The OSRM check is opt-in and separate from the unit and integration suites.

Set `DATABASE_URL` before generating the Prisma client. The PostgreSQL
placeholder URL in [CI](../.github/workflows/ci.yml) works without a running
database.

```sh
npm run format:check
npm run database:generate
npm run typecheck
npm run lint
npm run test:architecture
npm test -- src/modules/planning/travel-matrix
npm test
npm run test:integration -- travel-matrix.integration.spec.ts planning-trip.integration.spec.ts service-registration.integration.spec.ts isolation.integration.test.ts
npm run test:integration
npm run test:smoke:bl043
```

The [OSRM smoke test](../backend/scripts/bl043-osrm-smoke.cjs) builds the backend
and generates a fictional one-way block in memory. It sends the map directly to
a temporary `ghcr.io/project-osrm/osrm-backend:v26.11.0-debian` container
using `/opt/car.lua` and contraction hierarchies. It compares Table with two
independent Route requests and stops the container. The test requires no
local map file, school database or public routing endpoint.

On 2026-12-14, formatting, lint, typecheck, build and the module boundary
check passed. The backend suites passed 114 unit tests (40 for this module)
and 259 integration tests (two for this module). In the smoke test, Table
matched Route in both directions within 0.1 metre and after rounding seconds.

| Synthetic leg | Metres | Seconds |
| --- | ---: | ---: |
| School → service point | 218.7 | 32 |
| Service point → school | 1,319.8 | 220 |

Disconnected pairs, service failures and malformed responses are exercised
by [local HTTP tests](../backend/src/modules/planning/travel-matrix/osrm.provider.spec.ts).
The [integration tests](../backend/test/integration/travel-matrix.integration.spec.ts)
cover tenant isolation, direction, lifecycle and current coordinates for shared
approved stops. The synthetic graph verifies the adapter. Regional map coverage,
school vehicle suitability and production latency still require deployment checks.
