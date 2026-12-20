const AppError = require("../utils/AppError");

const parseEmails = (value) =>
    (value || "")
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean);

const isAdminOrOperator = (req, res, next) => {

    const role = String(req.user?.role || "").toLowerCase();

    const email = String(req.user?.email || "")
        .trim()
        .toLowerCase();

    // Read current environment values for every request.
    const adminEmails = parseEmails(process.env.ADMIN_EMAIL);
    const operatorEmails = parseEmails(process.env.OPERATOR_EMAIL);

    const isAllowedAdmin =
        role === "admin" && adminEmails.includes(email);

    const isAllowedOperator =
        role === "operator" && operatorEmails.includes(email);

    if (!isAllowedAdmin && !isAllowedOperator) {
        throw new AppError(
            "Administrator or operator access is required",
            403
        );
    }

    return next();
};

module.exports = isAdminOrOperator;