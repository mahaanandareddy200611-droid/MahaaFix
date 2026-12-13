import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import AuthContext from "./authContext.js";

import { refreshAccessToken } from "../api/api";
import {
    setAccessToken,
    clearAccessToken,
} from "../auth/accessTokenStore";

import {
    goWorkerOnline,
    goWorkerOffline,
    sendWorkerHeartbeat,
} from "../services/workerPresence.service";

import {
    Logout as logoutFromServer,
} from "../services/auth.service";

function isWorker(user) {
    return String(user?.role || "").toLowerCase() === "worker";
}

function presenceForUser(user) {
    return (
        isWorker(user) && user?.isOnline === true
    ) ? "online" : "offline";
}

export function AuthProvider({ children }) {
    const sessionVersion = useRef(0);

    const heartbeatEnabled = useRef(false);
    const heartbeatInFlight = useRef(null);

    // The access token is kept in memory, not localStorage.
    const [token, setToken] = useState(null);

    // The refresh-cookie request restores the session after a page reload.
    const [user, setUser] = useState(null);

    // Start in loading state while the initial refresh request is in progress.
    const [status, setStatus] = useState("loading");

    const [
        workerPresenceStatus,
        setWorkerPresenceStatus,
    ] = useState("offline");

    const [lastHeartbeatAt, setLastHeartbeatAt] = useState(null);

    const [authError, setAuthError] = useState("");
    const [presenceError, setPresenceError] = useState("");

    const applySession = useCallback(
        (accessToken, nextUser) => {
            if (
                typeof accessToken !== "string" ||
                !accessToken ||
                !nextUser ||
                typeof nextUser !== "object"
            ) {
                throw new Error(
                    "The authentication response is incomplete."
                );
            }

            // Update the shared in-memory token store and React state.
            setAccessToken(accessToken);

            setToken(accessToken);
            setUser(nextUser);
            setStatus("authenticated");

            setAuthError("");
            setPresenceError("");

            setWorkerPresenceStatus(presenceForUser(nextUser));
            setLastHeartbeatAt(nextUser.lastHeartbeat || null);
        },
        []
    );

    const login = useCallback(
        ({ accessToken, token: legacyToken, user }) => {
            const actualAccessToken = accessToken || legacyToken;

            sessionVersion.current += 1;

            applySession(actualAccessToken, user);
        },
        [applySession]
    );

    const clearLocalSession = useCallback(() => {
        sessionVersion.current += 1;

        clearAccessToken();

        setToken(null);
        setUser(null);
        setStatus("anonymous");

        setWorkerPresenceStatus("offline");
        setLastHeartbeatAt(null);

        setAuthError("");
        setPresenceError("");
    }, []);

    const refreshSession = useCallback(async () => {
        const versionAtStart = sessionVersion.current;

        // Do not update React state before the refresh request resolves.
        // The initial render already starts in the "loading" state.
        try {
            const result = await refreshAccessToken();

            if (versionAtStart !== sessionVersion.current) {
                return;
            }

            applySession(result.accessToken, result.user);
        } catch (error) {
            if (versionAtStart !== sessionVersion.current) {
                return;
            }

            const code = error.response?.status;

            if (code === 401 || code === 409) {
                clearLocalSession();
                return;
            }

            // A temporary backend/network failure is not proof that
            // the user's session is invalid.
            setStatus((current) =>
                current === "authenticated" ? current : "unavailable"
            );

            setAuthError(
                "We couldn't verify your session because the authentication service is unavailable. Please retry."
            );
        }
    }, [applySession, clearLocalSession]);

    // Keep React state synchronized when an Axios interceptor
    // refreshes the token outside the AuthContext.
    useEffect(() => {
        const handleAccessTokenUpdated = (event) => {
            const nextToken = event.detail?.accessToken;

            if (typeof nextToken === "string") {
                setToken(nextToken);
            }
        };

        const handleAuthenticationExpired = () => {
            clearLocalSession();
        };

        window.addEventListener(
            "mahaafix:access-token-updated",
            handleAccessTokenUpdated
        );

        window.addEventListener(
            "mahaafix:auth-expired",
            handleAuthenticationExpired
        );

        return () => {
            window.removeEventListener(
                "mahaafix:access-token-updated",
                handleAccessTokenUpdated
            );

            window.removeEventListener(
                "mahaafix:auth-expired",
                handleAuthenticationExpired
            );
        };
    }, [clearLocalSession]);

    const goOnline = useCallback(async () => {
        if (!isWorker(user)) {
            throw new Error("Only workers can change presence.");
        }

        heartbeatEnabled.current = false;

        setWorkerPresenceStatus("starting");
        setPresenceError("");

        try {
            const response = await goWorkerOnline(crypto.randomUUID());

            const timestamp =
                response.data?.lastHeartbeat || new Date().toISOString();

            setUser((current) => {
                if (!current) return current;

                return {
                    ...current,
                    isOnline: true,
                    lastHeartbeat: timestamp,
                };
            });

            setLastHeartbeatAt(timestamp);
            setWorkerPresenceStatus("online");
        } catch (error) {
            setWorkerPresenceStatus("unknown");

            setPresenceError(
                "The online result is uncertain. Check your presence before retrying."
            );

            throw error;
        }
    }, [user]);

    const goOffline = useCallback(async () => {
        if (!isWorker(user)) {
            throw new Error("Only workers can change presence.");
        }

        heartbeatEnabled.current = false;

        setWorkerPresenceStatus("stopping");
        setPresenceError("");

        try {
            if (heartbeatInFlight.current) {
                await heartbeatInFlight.current;
            }

            await goWorkerOffline(crypto.randomUUID());

            const timestamp = new Date().toISOString();

            setUser((current) => {
                if (!current) return current;

                return {
                    ...current,
                    isOnline: false,
                    lastSeen: timestamp,
                };
            });

            setWorkerPresenceStatus("offline");
        } catch (error) {
            setWorkerPresenceStatus("unknown");

            setPresenceError(
                "The offline result is uncertain. Please check again."
            );

            throw error;
        }
    }, [user]);

    const logout = useCallback(async () => {
        heartbeatEnabled.current = false;

        // Invalidate the local access token immediately.
        sessionVersion.current += 1;

        clearAccessToken();

        setToken(null);
        setUser(null);
        setStatus("anonymous");

        setWorkerPresenceStatus("offline");
        setLastHeartbeatAt(null);

        setAuthError("");
        setPresenceError("");

        try {
            // This endpoint revokes the server session
            // and clears the HttpOnly cookie.
            await logoutFromServer();
        } catch {
            // Local logout succeeded, but remote revocation
            // has not been confirmed.
            setAuthError(
                "You have been signed out in this tab, but the server could not confirm session revocation. Reconnect and sign out again."
            );
        }
    }, []);

    // Determine worker status before configuring the heartbeat effect.
    const isCurrentUserWorker = isWorker(user);

    // Worker heartbeat lifecycle remains in the AuthProvider.
    useEffect(() => {
        if (
            status !== "authenticated" ||
            !isCurrentUserWorker ||
            workerPresenceStatus !== "online"
        ) {
            heartbeatEnabled.current = false;
            return undefined;
        }

        heartbeatEnabled.current = true;

        const interval = setInterval(() => {
            if (
                !heartbeatEnabled.current ||
                heartbeatInFlight.current
            ) {
                return;
            }

            const request = sendWorkerHeartbeat()
                .then(() => {
                    const timestamp = new Date().toISOString();

                    setLastHeartbeatAt(timestamp);
                    setPresenceError("");

                    setUser((current) => {
                        if (!current) return current;

                        return {
                            ...current,
                            isOnline: true,
                            lastHeartbeat: timestamp,
                        };
                    });
                })
                .catch(() => {
                    setPresenceError(
                        "The last heartbeat failed. MahaaFix will try again."
                    );
                })
                .finally(() => {
                    heartbeatInFlight.current = null;
                });

            heartbeatInFlight.current = request;
        }, 45000);

        return () => {
            heartbeatEnabled.current = false;
            clearInterval(interval);
        };
    }, [
        status,
        isCurrentUserWorker,
        workerPresenceStatus,
    ]);

    const value = useMemo(
        () => ({
            token,
            user,
            status,
            authError,

            isAuthenticated: status === "authenticated",

            login,
            logout,
            refreshSession,

            workerPresenceStatus,
            lastHeartbeatAt,
            presenceError,

            goOnline,
            goOffline,
        }),
        [
            token,
            user,
            status,
            authError,
            login,
            logout,
            refreshSession,
            workerPresenceStatus,
            lastHeartbeatAt,
            presenceError,
            goOnline,
            goOffline,
        ]
    );

    // Restore the session using the HttpOnly refresh cookie.
    // The initial state is already "loading"; React state is updated
    // only after the refresh promise resolves or rejects.
    useEffect(() => {
        let active = true;
        const versionAtStart = sessionVersion.current;

        refreshAccessToken()
            .then((result) => {
                if (
                    !active ||
                    versionAtStart !== sessionVersion.current
                ) {
                    return;
                }

                applySession(result.accessToken, result.user);
            })
            .catch((error) => {
                if (
                    !active ||
                    versionAtStart !== sessionVersion.current
                ) {
                    return;
                }

                const code = error.response?.status;

                if (code === 401 || code === 409) {
                    clearLocalSession();
                    return;
                }

                // A temporary backend/network failure is not proof that
                // the user's session is invalid.
                setStatus((current) =>
                    current === "authenticated" ? current : "unavailable"
                );

                setAuthError(
                    "We couldn't verify your session because the authentication service is unavailable. Please retry."
                );
            });

        return () => {
            active = false;
        };
    }, [applySession, clearLocalSession]);

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
}
