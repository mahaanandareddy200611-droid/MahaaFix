const User = require("../../models/user");

const {
    getHeartbeatCutoff,
} = require("../../config/presence");

setInterval(async () => {
    try {
        const timeout = getHeartbeatCutoff();

        await User.updateMany(
    {
        role: "worker",
        isOnline: true,
        lastHeartbeat: {
            $lt: timeout,
        },
    },
    {
        $set: {
            isOnline: false,
        },
    }
);
    } catch (error) {
        console.error(
            "Worker presence cleanup failed",
            error
        );
    }
}, 30_000);