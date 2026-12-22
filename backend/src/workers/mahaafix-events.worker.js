require("dotenv").config();

const mongoose = require("mongoose");

const {
    Worker,
    UnrecoverableError
} = require("bullmq");

const connectDB = require("../config/db");

const OutBox = require("../models/OutBox");
const OutboxInbox = require("../models/OutboxInbox");

const {
    createOutboxConsumer
} = require("../infrastructure/outbox/outbox-consumer.service");

const {
    getRedisConnectionOptions
} = require("../infrastructure/redis/redis.connection");

const {
    EVENT_QUEUE_NAME
} = require("../infrastructure/queue/queue.constants");


let worker = null;
let shuttingDown = false;


// Graceful shutdown.

async function shutdown(signal) {

    if (shuttingDown) return;

    shuttingDown = true;

    console.log(`[Worker] Received ${signal}; shutting down`);

    try {

        if (worker) {
            await worker.close();
        }

        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }

        console.log("[Worker] Shutdown complete");

    } catch (error) {

        console.error("[Worker] Shutdown failed:", error.message);

        process.exitCode = 1;
    }
}


// Worker initialization.

async function startWorker() {

    // Connect MongoDB because the Outbox consumer
    // must load events and create Inbox receipts.

    await connectDB();

    if (shuttingDown) return;

    const outboxConsumer = createOutboxConsumer({
        OutBoxModel: OutBox,
        InboxModel: OutboxInbox
    });


    worker = new Worker(

        EVENT_QUEUE_NAME,

        async (job) => {

            console.log("[Worker] Processing:", {
                id: job.id,
                name: job.name
            });


            switch (job.name) {

                case "QUEUE_SMOKE_TEST": {

                    console.log(
                        "[Worker] Smoke-test job received:",
                        job.data
                    );

                    return {
                        success: true,
                        processedAt: new Date().toISOString()
                    };
                }


                case "QUEUE_RETRY_TEST": {

                    console.log(
                        `[Worker] Retry test: attempt ${job.attemptsMade + 1}`
                    );

                    if (job.attemptsMade < 2) {
                        throw new Error(
                            "Intentional failure to test BullMQ retries"
                        );
                    }

                    return {
                        success: true,
                        attemptsMade: job.attemptsMade + 1
                    };
                }


                case "OUTBOX_EVENT": {

                    try {

                        const result =
                            await outboxConsumer.receiveOutboxEvent(
                                job.data
                            );

                        console.log(
                            "[Worker] Outbox event received:",
                            result
                        );

                        return result;

                    } catch (error) {

                        // Invalid messages and unsupported event
                        // types should not be retried.

                        if (error.permanent) {
                            throw new UnrecoverableError(
                                error.message
                            );
                        }

                        // Infrastructure errors should be retried.
                        throw error;
                    }
                }


                default: {

                    throw new UnrecoverableError(
                        `Unsupported queue job: ${job.name}`
                    );
                }
            }
        },


        {
            connection: getRedisConnectionOptions({
                worker: true
            }),

            concurrency: 5
        }
    );


    worker.on("ready", () => {
        console.log(
            `[Worker] Listening on queue: ${EVENT_QUEUE_NAME}`
        );
    });


    worker.on("active", (job) => {
        console.log("[Worker] Job started:", job.id);
    });


    worker.on("completed", (job, result) => {
        console.log(
            "[Worker] Job completed:",
            job.id,
            result
        );
    });


    worker.on("failed", (job, error) => {
        console.error(
            "[Worker] Job failed:",
            job?.id,
            error.message
        );
    });


    worker.on("error", (error) => {
        console.error("[Worker] Runtime error:", error.message);
    });


    await worker.waitUntilReady();

    console.log("[Worker] MongoDB ready");
    console.log("[Worker] Redis connection ready");
}


process.once("SIGINT", () => {
    void shutdown("SIGINT");
});

process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
});


startWorker().catch(async (error) => {

    console.error("[Worker] Startup failed:", error.message);

    process.exitCode = 1;

    await shutdown("STARTUP_FAILURE");
});