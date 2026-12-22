require("dotenv").config();

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const OutBox = require("../src/models/OutBox");
const OutboxInbox = require("../src/models/OutboxInbox");
const Notification = require("../src/models/Notification");

const {
    createInboxProcessor,
} = require("../src/infrastructure/outbox/inbox-processor.service");

const {
    createNotificationHandlers,
} = require("../src/infrastructure/outbox/notification.handlers");

const {
    withTransaction,
} = require("../src/infrastructure/transactions/transaction");


const testRunId = randomUUID();

let counter = 0;

const createdOutboxIds = [];

const silentLogger = {
    error() {},
    warn() {},
};


function deferred() {

    let resolve;

    const promise = new Promise((res) => {
        resolve = res;
    });

    return {
        promise,
        resolve,
    };
}


// --------------------------------------------------
// CREATE REAL OUTBOX EVENT AND INBOX RECEIPT
// --------------------------------------------------

async function createTestEventAndReceipt() {

    counter++;

    const customerId = new mongoose.Types.ObjectId();

    const aggregateId =
        `inbox-processor-test-${testRunId}-${counter}`;

    const event = await OutBox.create({

        eventType: "JOB_CREATED",

        aggregateType: "Job",

        aggregateId,

        payload: {

            jobId: aggregateId,

            customerId: String(customerId),

            category: "repair",

        },

        status: "PUBLISHED",

        publishedAt: new Date(),

    });

    createdOutboxIds.push(event._id);


    const receipt = await OutboxInbox.create({

        outboxId: event._id,

        eventType: event.eventType,

        aggregateType: event.aggregateType,

        aggregateId: event.aggregateId,

        status: "PENDING",

        availableAt: new Date(),

    });


    return {
        event,
        receipt,
        customerId,
    };
}


// --------------------------------------------------
// SCOPE PROCESSOR TO ONE TEST RECEIPT
// --------------------------------------------------

function createScopedInboxModel(inboxId) {

    return {

        updateMany(filter, update, options) {

            return OutboxInbox.updateMany(
                {
                    ...filter,
                    _id: inboxId,
                },
                update,
                options
            );

        },


        findOneAndUpdate(filter, update, options) {

            return OutboxInbox.findOneAndUpdate(
                {
                    ...filter,
                    _id: inboxId,
                },
                update,
                options
            );

        },


        updateOne(filter, update, options) {

            return OutboxInbox.updateOne(
                {
                    ...filter,
                    _id: inboxId,
                },
                update,
                options
            );

        },

    };

}


// --------------------------------------------------
// CREATE PROCESSOR INSTANCE
// --------------------------------------------------
function createTestProcessor(
    receipt,
    handlers,
    instanceId,
    {
        leaseMs = 60_000,
        maxAttempts = 3,
        now,
    } = {}
) {

    return createInboxProcessor({

        InboxModel: createScopedInboxModel(receipt._id),

        OutBoxModel: OutBox,

        handlers,

        instanceId,

        leaseMs,

        maxAttempts,

        now,

        logger: silentLogger,

    });

}


// --------------------------------------------------
// DATABASE SETUP
// --------------------------------------------------

before(async () => {

    assert.ok(
        process.env.MONGO_TEST_URL,
        "MONGO_TEST_URL is required"
    );


    await mongoose.connect(
        process.env.MONGO_TEST_URL
    );


    const hello = await mongoose.connection.db
        .admin()
        .command({ hello: 1 });


    assert.ok(
        hello.setName || hello.msg === "isdbgrid",
        "MongoDB transactions require a replica set or sharded cluster"
    );


    await Promise.all([

        OutBox.init(),

        OutboxInbox.init(),

        Notification.init(),

    ]);

});


// --------------------------------------------------
// DATABASE CLEANUP
// --------------------------------------------------

after(async () => {

    try {

        if (
            mongoose.connection.readyState === 1 &&
            createdOutboxIds.length > 0
        ) {

            await Promise.all([

                Notification.deleteMany({
                    sourceOutboxId: {
                        $in: createdOutboxIds,
                    },
                }),

                OutboxInbox.deleteMany({
                    outboxId: {
                        $in: createdOutboxIds,
                    },
                }),

                OutBox.deleteMany({
                    _id: {
                        $in: createdOutboxIds,
                    },
                }),

            ]);

        }

    } finally {

        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }

    }

});


// ==================================================
// TEST 1
// SUCCESSFUL PROCESSING
// ==================================================

test(
    "processing an Inbox event creates a notification and completes both records",
    async () => {

        const {
            event,
            receipt,
            customerId,
        } = await createTestEventAndReceipt();


        const handlers = createNotificationHandlers();


        const processor = createTestProcessor(
            receipt,
            handlers,
            "processor-success"
        );


        const result = await processor.processOne();


        assert.equal(
            result.state,
            "completed"
        );


        const updatedInbox = await OutboxInbox
            .findById(receipt._id)
            .lean();


        const updatedOutbox = await OutBox
            .findById(event._id)
            .lean();


        const notifications = await Notification.find({
            sourceOutboxId: event._id,
        }).lean();


        assert.equal(
            updatedInbox.status,
            "COMPLETED"
        );


        assert.ok(updatedInbox.processedAt);


        assert.equal(
            updatedOutbox.status,
            "COMPLETED"
        );


        assert.ok(updatedOutbox.processedAt);

        assert.ok(updatedOutbox.inboxReceivedAt);


        assert.equal(
            notifications.length,
            1
        );


        assert.equal(
            String(notifications[0].recipient),
            String(customerId)
        );


        assert.equal(
            notifications[0].eventType,
            "JOB_CREATED"
        );

    }
);


// ==================================================
// TEST 2
// REPEATED PROCESSING AND NOTIFICATION IDEMPOTENCY
// ==================================================

test(
    "reprocessing a completed event does not create duplicate notifications",
    async () => {

        const {
            event,
            receipt,
        } = await createTestEventAndReceipt();


        const handlers = createNotificationHandlers();


        const processor = createTestProcessor(
            receipt,
            handlers,
            "processor-duplicate"
        );


        // First processing.
        const firstResult = await processor.processOne();


        assert.equal(
            firstResult.state,
            "completed"
        );


        // Attempt to process the same receipt again.
        const secondResult = await processor.processOne();


        assert.equal(
            secondResult.state,
            "idle"
        );


        // Also simulate the same notification handler
        // being invoked again for the same logical event.

        const authoritativeEvent = await OutBox
            .findById(event._id)
            .lean();


        for (let i = 0; i < 2; i++) {

            await withTransaction(async (session) => {

                await handlers.JOB_CREATED({

                    event: authoritativeEvent,

                    receipt,

                    session,

                });

            });

        }


        const notificationCount = await Notification.countDocuments({

            sourceOutboxId: event._id,

        });


        assert.equal(
            notificationCount,
            1
        );


        const updatedInbox = await OutboxInbox
            .findById(receipt._id)
            .lean();


        assert.equal(
            updatedInbox.status,
            "COMPLETED"
        );

    }
);


// ==================================================
// TEST 3
// TWO PROCESSOR INSTANCES COMPETE
// ==================================================

test(
    "two processor instances cannot process the same active receipt simultaneously",
    async () => {

        const {
            event,
            receipt,
        } = await createTestEventAndReceipt();


        const actualHandlers = createNotificationHandlers();


        const handlerEntered = deferred();

        const releaseHandler = deferred();


        let handlerInvocationCount = 0;


        const blockingHandlers = {

            JOB_CREATED: async (context) => {

                handlerInvocationCount++;

                handlerEntered.resolve();

                // Keep processor A inside its transaction.
                await releaseHandler.promise;

                await actualHandlers.JOB_CREATED(context);

            },

        };


        const processorA = createTestProcessor(
            receipt,
            blockingHandlers,
            "processor-A"
        );


        const processorB = createTestProcessor(
            receipt,
            actualHandlers,
            "processor-B"
        );


        const processingA = processorA.processOne();


        // Wait until processor A has acquired the receipt
        // and entered its handler.
        await handlerEntered.promise;


        try {

            // Processor B now tries to claim the same receipt.
            const resultB = await processorB.processOne();


            assert.equal(
                resultB.state,
                "idle"
            );


            assert.equal(
                handlerInvocationCount,
                1
            );

        } finally {

            // Always release processor A.
            releaseHandler.resolve();

        }


        const resultA = await processingA;


        assert.equal(
            resultA.state,
            "completed"
        );


        assert.equal(
            handlerInvocationCount,
            1
        );


        const notificationCount = await Notification.countDocuments({

            sourceOutboxId: event._id,

        });


        assert.equal(
            notificationCount,
            1
        );


        const updatedInbox = await OutboxInbox
            .findById(receipt._id)
            .lean();


        assert.equal(
            updatedInbox.status,
            "COMPLETED"
        );

    }
);


// ==================================================
// TEST 4
// TRANSACTION FAILURE AND ROLLBACK
// ==================================================

test(
    "transaction failure after notification creation leaves no partial notification",
    async () => {

        const {
            event,
            receipt,
        } = await createTestEventAndReceipt();


        const actualHandlers = createNotificationHandlers();


        const failingHandlers = {

            JOB_CREATED: async (context) => {

                // First write the notification inside the transaction.
                await actualHandlers.JOB_CREATED(context);


                // Then deliberately fail before transaction completion.
                throw new Error(
                    "FORCED_FAILURE_AFTER_NOTIFICATION_WRITE"
                );

            },

        };


        const processor = createTestProcessor(
            receipt,
            failingHandlers,
            "processor-rollback"
        );


        const result = await processor.processOne();


        assert.equal(
            result.state,
            "retry-scheduled"
        );


        const updatedInbox = await OutboxInbox
            .findById(receipt._id)
            .lean();


        const updatedOutbox = await OutBox
            .findById(event._id)
            .lean();


        const notificationCount = await Notification.countDocuments({

            sourceOutboxId: event._id,

        });


        // The transaction must not have committed the notification.
        assert.equal(
            notificationCount,
            0
        );


        // Failure recovery happens outside the aborted transaction.
        assert.equal(
            updatedInbox.status,
            "PENDING"
        );


        assert.equal(
            updatedInbox.lockedAt,
            null
        );


        assert.equal(
            updatedInbox.lockedBy,
            null
        );


        // The OutBox completion must also have rolled back.
        assert.equal(
            updatedOutbox.status,
            "PUBLISHED"
        );


        assert.equal(
            updatedOutbox.processedAt,
            null
        );

    }
);


// ==================================================
// TEST 5
// EXPIRED LEASE AND STALE PROCESSOR
// ==================================================

test(
    "expired lease allows takeover and prevents the stale processor from completing",
    async () => {

        const {
            event,
            receipt,
        } = await createTestEventAndReceipt();


        const actualHandlers = createNotificationHandlers();


        // Control time without waiting for real seconds.
        let currentTime = new Date();


        const now = () => new Date(currentTime);


        const leaseMs = 1000;


        const handlerEntered = deferred();

        const releaseFirstHandler = deferred();


        let firstProcessorHandlerCalls = 0;


        // Processor A deliberately gets stuck inside its handler.
        const blockingHandlers = {

            JOB_CREATED: async (context) => {

                firstProcessorHandlerCalls++;

                handlerEntered.resolve();


                await releaseFirstHandler.promise;


                await actualHandlers.JOB_CREATED(context);

            },

        };


        const processorA = createTestProcessor(
            receipt,
            blockingHandlers,
            "processor-stale-A",
            {
                leaseMs,
                maxAttempts: 3,
                now,
            }
        );


        const processorB = createTestProcessor(
            receipt,
            actualHandlers,
            "processor-recovery-B",
            {
                leaseMs,
                maxAttempts: 3,
                now,
            }
        );


        // A claims the receipt and enters its handler.
        const processingA = processorA.processOne();


        await handlerEntered.promise;


        const afterFirstClaim = await OutboxInbox
            .findById(receipt._id)
            .lean();


        assert.equal(
            afterFirstClaim.status,
            "PROCESSING"
        );

        assert.equal(
            afterFirstClaim.attempts,
            1
        );


        // Move time beyond A's lease.
        currentTime = new Date(
            currentTime.getTime() + leaseMs + 1
        );


        try {

            // B should reclaim the expired receipt.
            const resultB = await processorB.processOne();


            assert.equal(
                resultB.state,
                "completed"
            );


            const afterSecondClaim = await OutboxInbox
                .findById(receipt._id)
                .lean();


            assert.equal(
                afterSecondClaim.status,
                "COMPLETED"
            );


            assert.equal(
                afterSecondClaim.attempts,
                2
            );


        } finally {

            // Wake up stale processor A.
            releaseFirstHandler.resolve();

        }


        const resultA = await processingA;


        // A must recognize that its claim is no longer valid.
        assert.equal(
            resultA.state,
            "claim-lost"
        );


        const finalInbox = await OutboxInbox
            .findById(receipt._id)
            .lean();


        const finalOutbox = await OutBox
            .findById(event._id)
            .lean();


        const notificationCount = await Notification.countDocuments({

            sourceOutboxId: event._id,

        });


        assert.equal(
            finalInbox.status,
            "COMPLETED"
        );


        assert.equal(
            finalOutbox.status,
            "COMPLETED"
        );


        assert.equal(
            notificationCount,
            1
        );


        assert.equal(
            firstProcessorHandlerCalls,
            1
        );

    }
);
