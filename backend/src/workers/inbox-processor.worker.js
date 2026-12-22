require("dotenv").config();

const mongoose = require("mongoose");

const connectDB = require("../config/db");

const OutBox = require("../models/OutBox");
const OutboxInbox = require("../models/OutboxInbox");
const Notification = require("../models/Notification");

const {
    createInboxProcessor
} = require("../infrastructure/outbox/inbox-processor.service");

const {
    createNotificationHandlers
} = require("../infrastructure/outbox/notification.handlers");


const POLL_INTERVAL_MS = 1000;
const ERROR_RETRY_INTERVAL_MS = 2000;

let stopRequested = false;


const sleep = (ms) =>
    new Promise(resolve => setTimeout(resolve, ms));


async function runProcessorLoop(processor) {

    console.log("[InboxProcessor] Processing loop started");

    while (!stopRequested) {

        try {

            const result = await processor.processOne();

            if (result.state === "idle") {

                await sleep(POLL_INTERVAL_MS);

                continue;
            }

            console.log(
                "[InboxProcessor] Processing result:",
                result
            );

        } catch (error) {

            console.error(
                "[InboxProcessor] Runtime error:",
                error.message
            );

            await sleep(ERROR_RETRY_INTERVAL_MS);
        }
    }

    console.log("[InboxProcessor] Processing loop stopped");
}


async function main() {

    try {

        // 1. Connect to MongoDB.
        await connectDB();

        // 2. Ensure the important unique indexes exist
        // before processing events.

        await Promise.all([
            OutboxInbox.init(),
            Notification.init()
        ]);

        console.log("[InboxProcessor] MongoDB indexes ready");


        // 3. Create the business handler registry.
        const handlers = createNotificationHandlers();


        // 4. Create the Inbox Processor.
        const processor = createInboxProcessor({

            InboxModel: OutboxInbox,

            OutBoxModel: OutBox,

            handlers,

            instanceId: `inbox-processor-${process.pid}`,

            leaseMs: 30_000,

            maxAttempts: 8
        });


        // 5. Recover exhausted stale processing claims.
        const recovered =
            await processor.recoverExhaustedClaims();

        console.log(
            "[InboxProcessor] Recovered exhausted claims:",
            recovered
        );


        // 6. Start processing pending receipts.
        await runProcessorLoop(processor);

    } catch (error) {

        console.error(
            "[InboxProcessor] Startup failed:",
            error
        );

        process.exitCode = 1;

    } finally {

        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }

        console.log("[InboxProcessor] Shutdown complete");
    }
}


process.once("SIGINT", () => {

    console.log("[InboxProcessor] Received SIGINT");

    stopRequested = true;
});


process.once("SIGTERM", () => {

    console.log("[InboxProcessor] Received SIGTERM");

    stopRequested = true;
});


main();