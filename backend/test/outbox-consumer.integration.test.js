require("dotenv").config();

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const OutBox = require("../src/models/OutBox");
const OutboxInbox = require("../src/models/OutboxInbox");

const {
    createOutboxConsumer,
} = require("../src/infrastructure/outbox/outbox-consumer.service");


const testRunId = randomUUID();

let counter = 0;
const createdOutboxIds = [];


async function createTestOutboxEvent() {

    counter++;

    const event = await OutBox.create({

        eventType: "JOB_CREATED",

        aggregateType: "Job",

        aggregateId: `consumer-test-${testRunId}-${counter}`,

        payload: {
            customerId: "test-customer",
            testRunId,
        },

        status: "PENDING",

    });

    createdOutboxIds.push(event._id);

    return event;
}


before(async () => {

    assert.ok(
        process.env.MONGO_TEST_URL,
        "MONGO_TEST_URL is required"
    );

    await mongoose.connect(
        process.env.MONGO_TEST_URL
    );

    // Ensure the real MongoDB indexes exist before testing.
    await Promise.all([
        OutBox.init(),
        OutboxInbox.init(),
    ]);

});


after(async () => {

    try {

        if (
            mongoose.connection.readyState === 1 &&
            createdOutboxIds.length > 0
        ) {

            // Delete Inbox receipts first.
            await OutboxInbox.deleteMany({
                outboxId: {
                    $in: createdOutboxIds,
                },
            });

            await OutBox.deleteMany({
                _id: {
                    $in: createdOutboxIds,
                },
            });

        }

    } finally {

        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }

    }

});


// TEST 1
test(
    "first delivery creates one durable Inbox receipt",
    async () => {

        const event = await createTestOutboxEvent();

        const consumer = createOutboxConsumer();

        const result = await consumer.receiveOutboxEvent({
            outboxId: String(event._id),
        });


        assert.equal(result.state, "received");

        assert.equal(
            result.outboxId,
            String(event._id)
        );

        assert.ok(result.inboxId);


        const receipt = await OutboxInbox.findOne({
            outboxId: event._id,
        }).lean();


        assert.ok(receipt);

        assert.equal(
            receipt.eventType,
            event.eventType
        );

        assert.equal(
            receipt.aggregateType,
            event.aggregateType
        );

        assert.equal(
            receipt.aggregateId,
            event.aggregateId
        );

        assert.equal(
            receipt.status,
            "PENDING"
        );


        const count = await OutboxInbox.countDocuments({
            outboxId: event._id,
        });

        assert.equal(count, 1);

    }
);


// TEST 2
test(
    "repeated delivery does not create another Inbox receipt",
    async () => {

        const event = await createTestOutboxEvent();

        const consumer = createOutboxConsumer();


        const first = await consumer.receiveOutboxEvent({
            outboxId: String(event._id),
        });


        const second = await consumer.receiveOutboxEvent({
            outboxId: String(event._id),
        });


        assert.equal(first.state, "received");

        assert.equal(second.state, "duplicate");


        const count = await OutboxInbox.countDocuments({
            outboxId: event._id,
        });


        assert.equal(count, 1);

    }
);


// TEST 3
test(
    "simultaneous duplicate deliveries create only one Inbox receipt",
    async () => {

        const event = await createTestOutboxEvent();


        let initialLookupCount = 0;

        let releaseInitialLookups;

        const bothInitialLookupsCompleted = new Promise(
            (resolve) => {
                releaseInitialLookups = resolve;
            }
        );


        // This wrapper coordinates the first two Inbox reads.
        // Actual reads and writes still use MongoDB.
        const coordinatedInboxModel = {

            findOne(filter) {

                const query = OutboxInbox.findOne(filter);

                return {

                    lean: async () => {

                        const result = await query.lean();


                        // Force both deliveries to finish their
                        // initial lookup before either can insert.
                        if (initialLookupCount < 2) {

                            initialLookupCount++;

                            if (initialLookupCount === 2) {
                                releaseInitialLookups();
                            }

                            await bothInitialLookupsCompleted;

                        }

                        return result;

                    },

                };

            },


            create(...args) {
                return OutboxInbox.create(...args);
            },

        };


        const consumer = createOutboxConsumer({

            InboxModel: coordinatedInboxModel,

        });


        const results = await Promise.all([

            consumer.receiveOutboxEvent({
                outboxId: String(event._id),
            }),

            consumer.receiveOutboxEvent({
                outboxId: String(event._id),
            }),

        ]);


        // Verify that both deliveries passed the initial lookup.
        assert.equal(initialLookupCount, 2);


        // Exactly one insert should succeed.
        // The other should recover through E11000 handling.
        assert.deepEqual(

            results
                .map(result => result.state)
                .sort(),

            ["duplicate", "received"]

        );


        const count = await OutboxInbox.countDocuments({
            outboxId: event._id,
        });


        assert.equal(count, 1);

    }
);