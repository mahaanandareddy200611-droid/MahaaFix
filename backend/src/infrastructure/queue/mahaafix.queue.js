const { Queue } = require("bullmq");

const {
    getRedisConnectionOptions
} = require("../redis/redis.connection");

const {
    EVENT_QUEUE_NAME
} = require("./queue.constants");


const eventQueue = new Queue(EVENT_QUEUE_NAME, {

    connection: getRedisConnectionOptions(),

    defaultJobOptions: {

        // Retry failed jobs up to five attempts.
        attempts: 5,

        // Exponential retry delay.
        backoff: {
            type: "exponential",
            delay: 1000
        },

        // Retain completed jobs temporarily.
        removeOnComplete: {
            age: 3600,
            count: 1000
        },

        // Retain failed jobs for investigation.
        removeOnFail: {
            age: 24 * 3600,
            count: 5000
        }
    }
});


eventQueue.on("error", (error) => {
    console.error("[MahaaFix Queue]", error.message);
});


module.exports = {
    eventQueue,
    EVENT_QUEUE_NAME
};