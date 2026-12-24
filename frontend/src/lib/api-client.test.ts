import { afterEach, describe, expect, it, vi } from "vitest";
import { logoutWeb } from "@/modules/system/auth/contracts";
import { apiRequest } from "./api-client";
import { i18n, getErrorMessage } from "./i18n";

afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await i18n.changeLanguage("vi");
});

describe("API refresh deadlines", () => {
    it("releases an aborted caller while another caller uses the shared refresh", async () => {
        vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
        const refresh = Promise.withResolvers<Response>();
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockReturnValueOnce(refresh.promise)
            .mockResolvedValueOnce(Response.json({ ok: true }));
        vi.stubGlobal("fetch", fetch);
        const controller = new AbortController();
        let firstError: unknown;
        const first = apiRequest("/trip-tracking", {
            signal: controller.signal,
        }).catch((error) => {
            firstError = error;
        });
        const second = apiRequest("/trip-tracking/example");

        try {
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
            controller.abort();
            await vi.waitFor(
                () =>
                    expect(firstError).toMatchObject({
                        code: "REQUEST_ABORTED",
                        status: 0,
                    }),
                { timeout: 200 },
            );
            expect(fetch).toHaveBeenCalledTimes(3);
            refresh.resolve(new Response(null, { status: 204 }));
            await expect(second).resolves.toEqual({ ok: true });
            expect(fetch).toHaveBeenCalledTimes(4);
        } finally {
            refresh.resolve(new Response(null, { status: 503 }));
            await Promise.allSettled([first, second]);
        }
    });

    it("expires a stalled shared refresh and allows a fresh attempt", async () => {
        vi.useFakeTimers();
        vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
        const stalled = Promise.withResolvers<Response>();
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockImplementationOnce((_url, init?: RequestInit) => {
                const signal = init?.signal;
                signal?.addEventListener(
                    "abort",
                    () => stalled.reject(signal.reason),
                    { once: true },
                );
                return stalled.promise;
            })
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
            .mockResolvedValueOnce(Response.json({ ok: true }));
        vi.stubGlobal("fetch", fetch);
        let error: unknown;
        const first = apiRequest("/trip-tracking").catch((failure) => {
            error = failure;
        });

        try {
            await vi.advanceTimersByTimeAsync(12_000);
            expect(error).toMatchObject({ code: "REQUEST_ABORTED", status: 0 });
            await expect(apiRequest("/trip-tracking")).resolves.toEqual({
                ok: true,
            });
            expect(fetch).toHaveBeenCalledTimes(5);
        } finally {
            stalled.resolve(new Response(null, { status: 503 }));
            await first;
            vi.useRealTimers();
        }
    });

    it("skips an expired refresh that was queued behind a session request", async () => {
        vi.useFakeTimers();
        vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
        const loginResponse = Promise.withResolvers<Response>();
        const fetch = vi
            .fn()
            .mockReturnValueOnce(loginResponse.promise)
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockResolvedValueOnce(new Response(null, { status: 204 }));
        vi.stubGlobal("fetch", fetch);
        const login = apiRequest("/auth/login");
        await vi.advanceTimersByTimeAsync(0);
        let error: unknown;
        const tracking = apiRequest("/trip-tracking").catch((failure) => {
            error = failure;
        });

        try {
            await vi.advanceTimersByTimeAsync(12_000);
            expect(error).toMatchObject({ code: "REQUEST_ABORTED", status: 0 });
            loginResponse.resolve(new Response(null, { status: 204 }));
            await login;
            await apiRequest("/auth/logout");
            expect(fetch.mock.calls.map(([url]) => url)).toEqual([
                "http://api.test/api/auth/login",
                "http://api.test/api/trip-tracking",
                "http://api.test/api/auth/logout",
            ]);
        } finally {
            loginResponse.resolve(new Response(null, { status: 204 }));
            await Promise.allSettled([login, tracking]);
            vi.useRealTimers();
        }
    });
});

describe("API error presentation", () => {
    it("uses the error code instead of exposing the backend detail", async () => {
        vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
        vi.stubGlobal(
            "fetch",
            async () =>
                new Response(
                    JSON.stringify({
                        code: "AUTHENTICATION_ERROR",
                        detail: "Invalid credentials with diagnostic context",
                        status: 401,
                    }),
                    { status: 401 },
                ),
        );
        await expect(apiRequest("/auth/login")).rejects.toMatchObject({
            code: "AUTHENTICATION_ERROR",
            status: 401,
            message: "Vui lòng đăng nhập lại.",
        });
    });
    it("renders the same code in English after a language change", async () => {
        await i18n.changeLanguage("en");
        vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
        vi.stubGlobal(
            "fetch",
            async () =>
                new Response(
                    JSON.stringify({
                        code: "INVALID_CREDENTIALS",
                        detail: "Ignored",
                    }),
                    { status: 401 },
                ),
        );
        await expect(apiRequest("/auth/login")).rejects.toMatchObject({
            message: "The email or password is incorrect.",
        });
    });
    it("uses a safe localized fallback for an unknown code, even when detail contains markup", async () => {
        vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
        vi.stubGlobal(
            "fetch",
            async () =>
                new Response(
                    JSON.stringify({
                        code: "NEW_UNKNOWN_CODE",
                        detail: "<script>private diagnostics</script>",
                    }),
                    { status: 500 },
                ),
        );
        const error = await apiRequest("/auth/login").catch((error) => error);
        expect(getErrorMessage(error)).toBe("Đã xảy ra lỗi. Vui lòng thử lại.");
        await i18n.changeLanguage("en");
        expect(getErrorMessage(error)).toBe(
            "Something went wrong. Please try again.",
        );
    });
    it("completes web logout from response status even if the body is unreadable", async () => {
        vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
        const response = new Response(null, { status: 200 });
        const readBody = vi
            .spyOn(response, "json")
            .mockRejectedValue(new Error("Interrupted"));
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(response)
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ code: "AUTHENTICATION_ERROR" }), {
                    status: 401,
                }),
            );
        vi.stubGlobal("fetch", fetch);
        await expect(logoutWeb()).resolves.toBeUndefined();
        expect(readBody).not.toHaveBeenCalled();
        await expect(logoutWeb()).rejects.toMatchObject({
            code: "AUTHENTICATION_ERROR",
            status: 401,
        });
        expect(fetch).toHaveBeenCalledTimes(2);
    });
    it("localizes network failures and refresh failures through the same path", async () => {
        vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test/api");
        vi.stubGlobal("fetch", async () => {
            throw new TypeError("Network failed");
        });
        await expect(apiRequest("/users")).rejects.toMatchObject({
            code: "NETWORK_ERROR",
            status: 0,
        });
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(new Response("{}", { status: 401 }))
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ code: "AUTHENTICATION_ERROR" }), {
                    status: 401,
                }),
            );
        vi.stubGlobal("fetch", fetch);
        await expect(apiRequest("/users")).rejects.toMatchObject({
            code: "AUTHENTICATION_ERROR",
            message: "Vui lòng đăng nhập lại.",
        });
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});
