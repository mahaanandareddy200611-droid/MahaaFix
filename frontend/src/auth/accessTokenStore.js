let accessToken = null;

export function getAccessToken() {
    return accessToken;
}

export function setAccessToken(token) {
    if (typeof token !== "string" || token.length === 0) {
        throw new TypeError("A valid access token is required.");
    }

    accessToken = token;
}

export function clearAccessToken() {
    accessToken = null;
}