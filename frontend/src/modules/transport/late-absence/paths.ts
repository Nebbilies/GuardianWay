import { z } from "zod";

export const lateAbsenceListPath = "/admin/late-absences";
export const lateAbsenceId = z.uuid();

export function lateAbsenceDetailPath(id: string) {
    return lateAbsenceListPath + "/" + encodeURIComponent(id);
}
