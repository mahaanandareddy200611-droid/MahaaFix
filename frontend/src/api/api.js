import axios from "axios";

import {
    getAccessToken,
    setAccessToken,
    clearAccessToken,
} from "../auth/accessTokenStore";

const API_BASE_URL =
    import.meta.env.VITE_API_BASE_URL ||
    "http://localhost:5000";

const API_TIMEOUT_MS = 20000;

const REFRESH_ENDPOINT = "/api/v1/auth/refresh";

const PENDING_REFRESH_REQUEST_ID_KEY =
    "mahaafix.pendingRefreshRequestId";

const api = axios.create({
    baseURL: API_BASE_URL,
    timeout: API_TIMEOUT_MS,
    withCredentials: true,
    headers: {
        Accept: "application/json",
    },
});

// Separate client: refresh requests must never enter
// the normal API response-interceptor chain.
export const refreshClient = axios.create({
    baseURL: API_BASE_URL,
    timeout: API_TIMEOUT_MS,
    withCredentials: true,
    headers: {
        Accept: "application/json",
    },
});

let refreshPromise = null;

let memoryPendingRequestId = null;

function createRequestId() {
    if (!globalThis.crypto?.randomUUID) {
        throw new Error(
            "Secure UUID generation is unavailable in this browser."
        );
    }

    return globalThis.crypto.randomUUID();
}

function getPendingRefreshRequestId() {
    try {
        const stored = localStorage.getItem(
            PENDING_REFRESH_REQUEST_ID_KEY
        );

        if (stored) {
            memoryPendingRequestId = stored;
            return stored;
        }
    } catch {
        // Fall back to memory if browser storage is unavailable.
    }

    if (!memoryPendingRequestId) {
        memoryPendingRequestId = createRequestId();
    }

    try {
        localStorage.setItem(
            PENDING_REFRESH_REQUEST_ID_KEY,
            memoryPendingRequestId
        );
    } catch {
        // In-memory recovery works until this page is closed.
    }

    return memoryPendingRequestId;
}

export function clearPendingRefreshRequestId() {
    memoryPendingRequestId = null;

    try {
        localStorage.removeItem(
            PENDING_REFRESH_REQUEST_ID_KEY
        );
    } catch {
        // Nothing else to do.
    }
}

function notifyAuthenticationExpired() {
    clearAccessToken();

    if (typeof window !== "undefined") {
        window.dispatchEvent(
            new Event("mahaafix:auth-expired")
        );
    }
}

function notifyAccessTokenUpdated(accessToken) {
    if (typeof window !== "undefined") {
        window.dispatchEvent(
            new CustomEvent("mahaafix:access-token-updated", {
                detail: { accessToken },
            })
        );
    }
}

function isRetryableRefreshFailure(error) {
    // A timeout/network failure may happen after the DB transaction
    // committed. A 5xx can also be an uncertain outcome.
    return (
        !error.response ||
        error.response.status >= 500
    );
}

function handleDefinitiveRefreshFailure(error) {
    const status = error.response?.status;

    if (status === 401 || status === 409) {
        clearPendingRefreshRequestId();
        notifyAuthenticationExpired();
    }
}

async function executeRefresh() {
    const requestId = getPendingRefreshRequestId();

    const config = {
        headers: {
            "X-Refresh-Request-Id": requestId,
        },
    };

    let response;

    try {
        response = await refreshClient.post(
            REFRESH_ENDPOINT,
            {},
            config
        );
    } catch (firstError) {
        if (!isRetryableRefreshFailure(firstError)) {
            handleDefinitiveRefreshFailure(firstError);
            throw firstError;
        }

        // Retry exactly once with the SAME request ID.
        // This is essential for recovering a committed rotation
        // whose HTTP response was lost.
        try {
            response = await refreshClient.post(
                REFRESH_ENDPOINT,
                {},
                config
            );
        } catch (retryError) {
            handleDefinitiveRefreshFailure(retryError);
            throw retryError;
        }
    }

    const accessToken = response.data?.accessToken;

    if (
        typeof accessToken !== "string" ||
        accessToken.length === 0
    ) {
        throw new Error(
            "The refresh endpoint returned no access token."
        );
    }

    // Store the access token in memory only.
    setAccessToken(accessToken);

    clearPendingRefreshRequestId();

    notifyAccessTokenUpdated(accessToken);

    return response.data;
}

// Same-tab single-flight plus cross-tab Web Lock.
// The pending request ID also survives a page reload.
export function refreshAccessToken() {
    if (refreshPromise) {
        return refreshPromise;
    }

    const perform = async () => {
        if (
            typeof navigator !== "undefined" &&
            navigator.locks?.request
        ) {
            return navigator.locks.request(
                "mahaafix-refresh-token",
                { mode: "exclusive" },
                executeRefresh
            );
        }

        return executeRefresh();
    };

    refreshPromise = Promise.resolve()
        .then(perform)
        .finally(() => {
            refreshPromise = null;
        });

    return refreshPromise;
}

// Attach only the in-memory access token.
api.interceptors.request.use(
    (config) => {
        config.headers = config.headers || {};

        if (config.skipAuthorization) {
            delete config.headers.Authorization;
            delete config.skipAuthorization;
            return config;
        }

        const token = getAccessToken();

        if (token) {
            config.headers.Authorization =
                `Bearer ${token}`;
        }

        return config;
    },
    (error) => Promise.reject(error)
);

function shouldSkipAutomaticRefresh(config) {
    if (config.skipAuthRefresh) {
        return true;
    }

    const url = config.url || "";

    const excludedPaths = [
        "/api/v1/auth/login",
        "/api/v1/auth/signup",
        "/api/v1/auth/refresh",
        "/api/v1/auth/logout",
        "/api/v1/auth/forget-password",
        "/api/v1/auth/verify-reset-otp",
        "/api/v1/auth/reset-password",
    ];

    return excludedPaths.some((path) =>
        url.includes(path)
    );
}

api.interceptors.response.use(
    (response) => response,

    async (error) => {
        const originalRequest = error.config;

        if (
            error.response?.status !== 401 ||
            !originalRequest ||
            shouldSkipAutomaticRefresh(originalRequest)
        ) {
            return Promise.reject(error);
        }

        // Never enter an infinite retry loop.
        if (originalRequest._authRetry) {
            notifyAuthenticationExpired();
            return Promise.reject(error);
        }

        originalRequest._authRetry = true;

        try {
            const result = await refreshAccessToken();

            originalRequest.headers =
                originalRequest.headers || {};

            originalRequest.headers.Authorization =
                `Bearer ${result.accessToken}`;

            // The original request is retried exactly once.
            return api.request(originalRequest);
        } catch (refreshError) {
            return Promise.reject(refreshError);
        }
    }
);

export default api;