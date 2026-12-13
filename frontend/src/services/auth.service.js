import api from "../api/api";
import {
    clearPendingRefreshRequestId,
} from "../api/api";

const AUTH_BASE_URL = "/api/v1/auth";

export const Login = async (data) => {
    const response = await api.post(
        `${AUTH_BASE_URL}/login`,
        data,
        {
            skipAuthorization: true,
            skipAuthRefresh: true,
        }
    );

    // A newly authenticated session must not reuse an old
    // pending refresh request ID from a previous session.
    clearPendingRefreshRequestId();

    return response;
};

export const Logout = () => {
    return api.post(
        `${AUTH_BASE_URL}/logout`,
        {},
        {
            skipAuthorization: true,
            skipAuthRefresh: true,
            headers: {
                "X-Requested-With": "XMLHttpRequest",
            },
        }
    );
};

export const Signup = (data) => {
    return api.post(
        `${AUTH_BASE_URL}/signup`,
        data,
        {
            skipAuthorization: true,
            skipAuthRefresh: true,
        }
    );
};

export const Forgotpassword = (data) => {
    return api.post(
        `${AUTH_BASE_URL}/forget-password`,
        data,
        {
            skipAuthorization: true,
            skipAuthRefresh: true,
        }
    );
};

export const VerifyOTP = (data) => {
    return api.post(
        `${AUTH_BASE_URL}/verify-reset-otp`,
        data,
        {
            skipAuthorization: true,
            skipAuthRefresh: true,
        }
    );
};

export const ChangePassword = (data) => {
    return api.post(
        `${AUTH_BASE_URL}/reset-password`,
        data,
        {
            skipAuthorization: true,
            skipAuthRefresh: true,
        }
    );
};

export const Dashboard = () => {
    return api.get("/api/v1/jobs/my-jobs");
};