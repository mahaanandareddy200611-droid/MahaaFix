import {
    beforeEach,
    afterAll,
    describe,
    expect,
    it,
} from "vitest";

import MockAdapter from "axios-mock-adapter";

import api, {
    refreshClient,
} from "../api";

import {
    getAccessToken,
    setAccessToken,
    clearAccessToken,
} from "../../auth/accessTokenStore";

const apiMock = new MockAdapter(api);
const refreshMock = new MockAdapter(refreshClient);

const REFRESH_ENDPOINT = "/api/v1/auth/refresh";

beforeEach(() => {
    apiMock.reset();
    refreshMock.reset();

    clearAccessToken();

    localStorage.clear();
});

afterAll(() => {
    apiMock.restore();
    refreshMock.restore();
});

describe("Browser authentication integration", () => {

    it("keeps the access token in memory, not localStorage", () => {
        setAccessToken("test-access-token");

        expect(getAccessToken()).toBe(
            "test-access-token"
        );

        expect(
            localStorage.getItem("token")
        ).toBeNull();
    });

    it("refreshes once for ten simultaneous expired requests", async () => {
        setAccessToken("expired-access-token");

        apiMock
            .onGet("/protected")
            .reply((config) => {
                if (
                    config.headers.Authorization ===
                    "Bearer expired-access-token"
                ) {
                    return [
                        401,
                        { message: "Access token expired" },
                    ];
                }

                return [
                    200,
                    { success: true },
                ];
            });

        refreshMock
            .onPost(REFRESH_ENDPOINT)
            .reply(200, {
                success: true,
                accessToken: "new-access-token",
                user: {
                    id: "user-1",
                    name: "Test User",
                    role: "customer",
                },
            });

        const requests = Array.from(
            { length: 10 },
            () => api.get("/protected")
        );

        const responses = await Promise.all(requests);

        expect(responses).toHaveLength(10);

        expect(
            responses.every(
                (response) => response.status === 200
            )
        ).toBe(true);

        expect(refreshMock.history.post).toHaveLength(1);

        expect(getAccessToken()).toBe(
            "new-access-token"
        );
    });

    it("reuses the same refresh request ID after an uncertain 5xx response", async () => {
        setAccessToken("expired-access-token");

        apiMock
            .onGet("/protected")
            .replyOnce(401)
            .onGet("/protected")
            .reply(200, { success: true });

        refreshMock
            .onPost(REFRESH_ENDPOINT)
            .replyOnce(500, {
                message: "Temporary server failure",
            })
            .onPost(REFRESH_ENDPOINT)
            .reply(200, {
                success: true,
                accessToken: "recovered-access-token",
                user: {
                    id: "user-1",
                    name: "Test User",
                    role: "customer",
                },
            });

        const response = await api.get("/protected");

        expect(response.status).toBe(200);

        expect(refreshMock.history.post).toHaveLength(2);

        const firstRequestId =
            refreshMock.history.post[0].headers[
                "X-Refresh-Request-Id"
            ];

        const secondRequestId =
            refreshMock.history.post[1].headers[
                "X-Refresh-Request-Id"
            ];

        expect(firstRequestId).toBeTruthy();

        expect(secondRequestId).toBe(
            firstRequestId
        );

        expect(getAccessToken()).toBe(
            "recovered-access-token"
        );
    });

    it("does not attempt refresh when login credentials are rejected", async () => {
        apiMock
            .onPost("/api/v1/auth/login")
            .reply(401, {
                message: "Invalid email or password",
            });

        await expect(
            api.post("/api/v1/auth/login", {
                email: "test@example.com",
                password: "wrong-password",
            })
        ).rejects.toMatchObject({
            response: {
                status: 401,
            },
        });

        expect(refreshMock.history.post).toHaveLength(0);
    });

    it("clears the in-memory access token when refresh is rejected", async () => {
        setAccessToken("expired-access-token");

        apiMock
            .onGet("/protected")
            .reply(401);

        refreshMock
            .onPost(REFRESH_ENDPOINT)
            .reply(401, {
                message: "Invalid refresh token",
            });

        await expect(
            api.get("/protected")
        ).rejects.toMatchObject({
            response: {
                status: 401,
            },
        });

        expect(getAccessToken()).toBeNull();
    });
});