import { afterEach, expect, it } from "vitest";
import { errorMessage, i18n } from "./index";

afterEach(async () => {
    await i18n.changeLanguage("vi");
});
it.each(["en", "vi"])(
    "translates assignment conflicts in %s",
    async (language) => {
        await i18n.changeLanguage(language);
        for (const code of [
            "TRIP_VEHICLE_TIME_CONFLICT",
            "TRIP_DRIVER_TIME_CONFLICT",
            "TRIP_ASSIGNMENT_WINDOW_INVALID",
        ]) {
            expect(errorMessage(code)).not.toBe(errorMessage("UNKNOWN_ERROR"));
            expect(errorMessage(code)).not.toContain(code);
            expect(errorMessage(code)).not.toContain("?");
        }
    },
);
it("preserves Vietnamese diacritics in the trip form's conflict message", async () => {
    await i18n.changeLanguage("vi");
    expect(errorMessage("TRIP_VEHICLE_TIME_CONFLICT")).toContain(
        "Xe đã được phân công cho chuyến trùng giờ",
    );
});
