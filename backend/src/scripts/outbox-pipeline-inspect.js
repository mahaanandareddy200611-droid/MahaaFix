require("dotenv").config();

const mongoose = require("mongoose");

const connectDB = require("../config/db");

const OutBox = require("../models/OutBox");
const OutboxInbox = require("../models/OutboxInbox");
const Notification = require("../models/Notification");

const {
    eventQueue,
    EVENT_QUEUE_NAME
} = require("../infrastructure/queue/mahaafix.queue");


async function main() {

    try {

        await connectDB();
        await eventQueue.waitUntilReady();

        // 1. OutBox status counts.
        const outboxCounts = await OutBox.aggregate([
            {
                $group: {
                    _id: "$status",
                    count: { $sum: 1 }
                }
            }
        ]);

        // 2. Inbox status counts.
        const inboxCounts = await OutboxInbox.aggregate([
            {
                $group: {
                    _id: "$status",
                    count: { $sum: 1 }
                }
            }
        ]);

        // 3. BullMQ queue counts.
        const queueCounts = await eventQueue.getJobCounts(
            "wait",
            "active",
            "completed",
            "failed",
            "delayed",
            "paused"
        );

        // 4. Latest published OutBox events without receipts.
        const unpublishedReceipts = await OutBox.find({
            status: "PUBLISHED",
            inboxReceivedAt: null
        })
            .select("_id eventType status publishedAt attempts dispatchGeneration")
            .sort({ publishedAt: -1 })
            .limit(10)
            .lean();


        // Check whether each published OutBox event
// actually has a corresponding Inbox receipt.

// Fetch published events regardless of receipt confirmation.
const recentPublishedEvents = await OutBox.find({
    status: "PUBLISHED"
})
    .select("_id eventType status publishedAt inboxReceivedAt attempts dispatchGeneration")
    .sort({ publishedAt: -1 })
    .limit(20)
    .lean();


// Check each published event against the Inbox collection.
const receiptChecks = await Promise.all(
    recentPublishedEvents.map(async (event) => {

        const receipt = await OutboxInbox.exists({
            outboxId: event._id
        });

        return {
            outboxId: String(event._id),
            eventType: event.eventType,
            hasInboxReceipt: Boolean(receipt),
            inboxReceivedAt: event.inboxReceivedAt
        };
    })
);

        // 5. Recent Inbox receipts.
        const recentReceipts = await OutboxInbox.find()
            .select("_id outboxId eventType status attempts")
            .sort({ createdAt: -1 })
            .limit(10)
            .lean();


        // Notification counts grouped by event type.
const notificationCounts = await Notification.aggregate([
    {
        $group: {
            _id: "$eventType",
            count: { $sum: 1 }
        }
    },
    {
        $sort: { _id: 1 }
    }
]);

const notificationTotal = await Notification.countDocuments();


// Inspect recent notifications.
const recentNotifications = await Notification.find()
    .select(
        "recipient sourceOutboxId eventType title message readAt createdAt"
    )
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

        // 6. Recent failed and waiting BullMQ jobs.
        const jobs = await eventQueue.getJobs(
            ["waiting", "active", "failed"],
            0,
            19,
            true
        );

        const jobDetails = jobs.map(job => ({
            id: job.id,
            name: job.name,
            attemptsMade: job.attemptsMade,
            failedReason: job.failedReason
        }));

        console.log("\n========== PIPELINE INSPECTION ==========");

        console.log("\nOUTBOX STATUS COUNTS:");
        console.dir(outboxCounts, { depth: null });

        console.log("\nINBOX STATUS COUNTS:");
        console.dir(inboxCounts, { depth: null });

        console.log("\nBULLMQ QUEUE COUNTS:");
        console.dir(queueCounts, { depth: null });

        console.log("\nPUBLISHED EVENTS WITHOUT RECEIPTS:");
        console.dir(unpublishedReceipts, { depth: null });

        console.log("\nRECENT INBOX RECEIPTS:");
        console.dir(recentReceipts, { depth: null });

        console.log("\nRECENT WAITING / ACTIVE / FAILED JOBS:");
        console.dir(jobDetails, { depth: null });

        console.log("\nACTUAL OUTBOX-INBOX RECEIPT MATCHES:");

console.dir(receiptChecks, {
    depth: null
});

console.log("\nACTUAL OUTBOX-INBOX RECEIPT MATCHES:");

console.dir(receiptChecks, {
    depth: null
});

console.log("\nNOTIFICATION TOTAL:");
console.log(notificationTotal);

console.log("\nNOTIFICATIONS BY EVENT TYPE:");
console.dir(notificationCounts, { depth: null });

console.log("\nRECENT NOTIFICATIONS:");
console.dir(recentNotifications, { depth: null });

        console.log("\n=========================================\n");

    } catch (error) {

        console.error(
            "[PipelineInspect] Failed:",
            error
        );

        process.exitCode = 1;

    } finally {

        await eventQueue.close();

        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }
    }
}


main();