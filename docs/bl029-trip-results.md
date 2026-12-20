# BL-029 trip history and student results

School coordinators and parents use the same two authenticated GET endpoints. The OpenAPI operations under **Trips** include sample responses for a coordinator and a parent viewing the same ride.

## Find a trip

`GET /api/trip-results?dateFrom=2026-09-08&dateTo=2026-09-08&direction=PICKUP`

Use 1–31 inclusive school-local service dates. Optional filters are `direction`, `tripId`, `studentId`, `page` and `limit`. The default page size is 10 and the maximum is 100. Trips are ordered by service date, planned start and trip ID. Both endpoints include `metadata.schoolTimezone`, including empty pages. Format instants in that timezone and keep the service date as a calendar date.

Each trip includes its planned vehicle ID and code, planned start, saved milestones and the manifest preparation timestamp. A null preparation time indicates that the roster has yet to be prepared. A prepared roster may contain zero students. Assignment intervals carry the vehicle code. Coordinators also see the actual driver ID and name. Parents receive their child's related intervals on drill-down with both driver fields set to null.

## Compare the roster with attendance

`GET /api/trip-results/{tripId}/students` returns one row per visible student, ordered by student code and ID. Students can appear through either a current passenger record or saved operational evidence. Use `?studentId={id}` for the evidence behind a row. The unfiltered roster sets `evidence` to null.

| Result field | How to display it |
| --- | --- |
| `plan` | The current saved passenger and planned stop/time. Null indicates no current roster entry. An observation can still refer to an earlier passenger or stop version. |
| `hasOutsideManifestObservation` | True when an original observation for the student was recorded outside the roster. The flag records history even after a revision or void. |
| `attendanceStatus` | `NOT_BOARDED` means no effective boarding is recorded. `ON_BOARD` and `ALIGHTED` reflect the ordered movements. Show `REVIEW_REQUIRED` for conflicting evidence. |
| `disposition` | Show a matched applied absence, confirmed absence, pending verification, conflicting disposition or no disposition separately from attendance. A completed trip can still have a student with no recorded boarding. |
| `movements` | Show occurrence and entry times separately. A replacement or void retains the visible original. `originalMethod` comes from the visible original. A correction into the child's history can have a null original, method and event ID. |
| `transfers` and `assignments` | Identify the actual vehicle and trip on each referenced segment. Coordinators also receive the driver ID. A transfer across trips includes the counterpart segment only when the caller may read that trip for the student. An unavailable side is null. The outgoing assignment may end at the handover instant. The receiving assignment must still be active at that instant. A transfer remains reviewable. A vehicle change alone cannot establish boarding or alighting. |
| `closeItem` | The student's saved closing decision and its scoped evidence links. The trip summary carries the closing milestone. Later attendance revisions can change the current status independently. |

The read model recognizes a linked `APPLIED` absence on an `ABSENT_APPROVED` passenger. When the passenger entry is retired, the absence stays in history and can appear with `plan: null`. A current `EXPECTED` entry keeps its own disposition while drill-down preserves the previous absence. For resolution fixtures, `PICKUP_NO_SHOW` or `DROPOFF_VERIFICATION` with outcome `ABSENT_CONFIRMED` requires a resolver, a resolution time and a consistent revision chain. An unresolved `DROPOFF_VERIFICATION` with outcome `PENDING` stays visible as pending. Unknown or inconsistent records require review. The correction and resolution writers should confirm these stored values when their contracts are finalized.

## Access and empty states

The service scopes trip discovery, counts, student pages and evidence to the authenticated school before pagination. For a parent, the same tracking grant must cover the trip's planned start and the time of the read. This implements the conservative D-029 proposal pending product confirmation. Closing a grant takes effect on the next request. A later grant cannot reopen trips predating it.

An ordinary search with no matches returns HTTP 200 with an empty page and a scoped total of zero. An unknown or inaccessible explicit ID returns the same HTTP 404. Malformed filters return HTTP 400. Missing authentication returns HTTP 401 and an excluded role or inactive school/account returns HTTP 403. Results carry `Cache-Control: no-store`.
