export type AssignmentWindow = { start: Date; end: Date };
export type AssignmentStop = { sequenceNo: number; plannedAt: Date };

// BL-091: saved itinerary, half-open occupancy, no turnaround buffer.
export function assignmentWindow(
    start: Date,
    stops: readonly AssignmentStop[],
): AssignmentWindow | null {
    if (!Number.isFinite(start.getTime()) || !stops.length) {
        return null;
    }
    let previousSequence = 0;
    let previousTime = start.getTime();
    for (const stop of stops) {
        const time = stop.plannedAt.getTime();
        if (
            !Number.isInteger(stop.sequenceNo) ||
            stop.sequenceNo <= previousSequence ||
            !Number.isFinite(time) ||
            time < previousTime
        ) {
            return null;
        }
        previousSequence = stop.sequenceNo;
        previousTime = time;
    }
    return previousTime > start.getTime()
        ? { start, end: new Date(previousTime) }
        : null;
}

export function assignmentWindowsOverlap(
    a: AssignmentWindow,
    b: AssignmentWindow,
) {
    return a.start < b.end && b.start < a.end;
}
