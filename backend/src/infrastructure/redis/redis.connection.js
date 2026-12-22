const IORedis = require("ioredis");


function getRedisConnectionOptions({ worker = false } = {}) {

    const redisUrl =
        process.env.REDIS_URL || "redis://127.0.0.1:6379";

    let parsedUrl;

    try {
        parsedUrl = new URL(redisUrl);
    } catch {
        throw new Error("REDIS_URL must be a valid URL");
    }

    if (!["redis:", "rediss:"].includes(parsedUrl.protocol)) {
        throw new Error(
            "REDIS_URL must use redis:// or rediss://"
        );
    }

    const options = {
        host: parsedUrl.hostname,
        port: Number(parsedUrl.port || 6379),

        // Producers fail relatively quickly.
        // Workers keep waiting for Redis to reconnect.
        maxRetriesPerRequest: worker ? null : 1,

        retryStrategy(times) {
            return Math.min(times * 500, 5000);
        }
    };


    if (parsedUrl.username) {
        options.username = decodeURIComponent(
            parsedUrl.username
        );
    }

    if (parsedUrl.password) {
        options.password = decodeURIComponent(
            parsedUrl.password
        );
    }


    const databasePath = parsedUrl.pathname.slice(1);

    if (databasePath) {
        const database = Number(databasePath);

        if (!Number.isInteger(database) || database < 0) {
            throw new Error(
                "Invalid Redis database number"
            );
        }

        options.db = database;
    }


    if (parsedUrl.protocol === "rediss:") {
        options.tls = {};
    }

    return options;
}


function createRedisConnection({ worker = false } = {}) {

    const connection = new IORedis(
        getRedisConnectionOptions({ worker })
    );

    connection.on("error", (error) => {
        console.error(
            `[Redis ${worker ? "Worker" : "Producer"}]`,
            error.message
        );
    });

    return connection;
}


module.exports = {
    getRedisConnectionOptions,
    createRedisConnection
};