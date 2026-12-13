const AppError = require("../utils/AppError");
const asyncHandler = require("./asyncHandler");

module.exports = asyncHandler(async (req, res, next) => {

    const job = req.job;
    const user = req.user;

    const userId = user?.id?.toString();

    if (!job || !user || !userId) {
        throw new AppError("Not authorized", 403);
    }

    if (user.role === "admin" || user.role === "operator") {
        return next();
    }

    if (user.role === "worker") {

        if (job.worker?.workerid?.toString() !== userId) {
            throw new AppError(
                "This job is not assigned to you",
                403
            );
        }

        return next();
    }

    if (user.role === "customer") {

        if (job.customer?.userid?.toString() !== userId) {
            throw new AppError(
                "You are not the owner of this job",
                403
            );
        }

        return next();
    }

    throw new AppError("Not authorized", 403);
});