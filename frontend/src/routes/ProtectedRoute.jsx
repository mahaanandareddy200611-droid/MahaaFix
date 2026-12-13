import {
    Navigate,
    Outlet,
    useLocation,
} from "react-router-dom";

import { useAuth } from "../context/authContext.js";

export default function ProtectedRoute({ allowedRoles = [] }) {
    const { user, status } = useAuth();
    const location = useLocation();

    if (status === "loading" || status === "refreshing") {
        return <div>Loading session...</div>;
    }

    if (status !== "authenticated") {
        return (
            <Navigate
                to="/login"
                replace
                state={{ from: location }}
            />
        );
    }

    if (
        allowedRoles.length > 0 &&
        !allowedRoles.includes(
            String(user?.role || "").toLowerCase()
        )
    ) {
        return <Navigate to="/dashboard" replace />;
    }

    return <Outlet />;
}