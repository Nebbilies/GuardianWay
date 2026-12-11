import { beforeEach, expect, it, vi } from "vitest";
import { transaction } from "../../../config/database";
import { manifestTransaction } from "./manifest.service";

vi.mock("../../../config/database", () => ({
    transaction: vi.fn(),
}));
beforeEach(() => {
    vi.mocked(transaction).mockReset();
});

const adapterError = (code: string) =>
    Object.assign(new Error("Database commit failed"), {
        name: "DriverAdapterError",
        cause: { originalCode: code },
    });

it.each(["40001", "40P01"])(
    "retries direct pg adapter commit failure %s",
    async (code) => {
        vi.mocked(transaction)
            .mockRejectedValueOnce(adapterError(code))
            .mockResolvedValueOnce(42);
        expect(await manifestTransaction(async () => 42)).toBe(42);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(
            vi
                .mocked(transaction)
                .mock.calls.every((call) => call[1] === "Serializable"),
        ).toBe(true);
    },
);
it("maps exhausted direct commit conflicts to the existing concurrency code", async () => {
    vi.mocked(transaction).mockRejectedValue(adapterError("40001"));
    await expect(manifestTransaction(async () => 42)).rejects.toMatchObject({
        code: "MANIFEST_CONCURRENT_CHANGE",
    });
    expect(transaction).toHaveBeenCalledTimes(3);
});
it.each([adapterError("23503"), new Error("TransactionWriteConflict")])(
    "does not retry unrelated failures %#",
    async (error) => {
        vi.mocked(transaction).mockRejectedValue(error);
        await expect(manifestTransaction(async () => 42)).rejects.toBe(error);
        expect(transaction).toHaveBeenCalledTimes(1);
    },
);
