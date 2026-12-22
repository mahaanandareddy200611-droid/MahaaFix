require("dotenv").config();

const mongoose = require("mongoose");
const crypto = require("node:crypto");

const connectDB = require("../config/db");

const OutBox = require("../models/OutBox");

const {
    eventQueue
} = require("../infrastructure/queue/mahaafix.queue");

const {
    createOutboxRelay
} = require("../infrastructure/outbox/outbox-relay.service");


// Relay configuration.

const POLL_INTERVAL_MS = 1000;
const RECONCILE_INTERVAL_MS = 15000;
const ERROR_RETRY_INTERVAL_MS = 2000;


// Unique identity for this relay process.

const instanceId =
    `outbox-relay-${process.pid}-${crypto.randomUUID()}`;


// Create the relay service.

const relay = createOutboxRelay({
    OutBox,
    eventQueue,
    instanceId
});


const sleep = (ms) =>
    new Promise(resolve => setTimeout(resolve, ms));


let stopRequested = false;


async function runRelayLoop() {

    let nextReconciliationAt = 0;

    console.log("[OutboxRelay] Started:", instanceId);

    while (!stopRequested) {

        try {

            // Try publishing one pending Outbox event.
            const result = await relay.relayOne();

            if (result.state !== "idle") {
                console.log(
                    "[OutboxRelay] Dispatch result:",
                    result
                );
            }


            // Periodically check published events
            // that have not received an Inbox receipt.

            if (Date.now() >= nextReconciliationAt) {

                const summary =
                    await relay.reconcilePublishedWithoutInbox();

                if (summary.scanned > 0) {
                    console.log(
                        "[OutboxRelay] Reconciliation:",
                        summary
                    );
                }

                nextReconciliationAt =
                    Date.now() + RECONCILE_INTERVAL_MS;
            }


            // Avoid unnecessary database polling
            // when no Outbox event is available.

            if (result.state === "idle") {
                await sleep(POLL_INTERVAL_MS);
            }

        } catch (error) {

            console.error(
                "[OutboxRelay] Processing error:",
                error.message
            );

            await sleep(ERROR_RETRY_INTERVAL_MS);
        }
    }

    console.log("[OutboxRelay] Loop stopped");
}


async function main() {

    try {

        // 1. Connect to MongoDB.
        await connectDB();

        // 2. Wait until Redis is available.
        await eventQueue.waitUntilReady();

        console.log("[OutboxRelay] MongoDB ready");
        console.log("[OutboxRelay] Redis ready");

        // 3. Start continuous relay polling.
        await runRelayLoop();

    } catch (error) {

        console.error(
            "[OutboxRelay] Startup failed:",
            error.message
        );

        process.exitCode = 1;

    } finally {

        console.log("[OutboxRelay] Shutting down");

        try {
            await eventQueue.close();
        } catch (error) {
            console.error(
                "[OutboxRelay] Queue shutdown error:",
                error.message
            );
        }

        try {
            if (mongoose.connection.readyState !== 0) {
                await mongoose.disconnect();
            }
        } catch (error) {
            console.error(
                "[OutboxRelay] MongoDB shutdown error:",
                error.message
            );
        }

        console.log("[OutboxRelay] Shutdown complete");
    }
}


// Graceful shutdown signals.

process.once("SIGINT", () => {
    console.log("[OutboxRelay] Received SIGINT");
    stopRequested = true;
});

process.once("SIGTERM", () => {
    console.log("[OutboxRelay] Received SIGTERM");
    stopRequested = true;
});


main();