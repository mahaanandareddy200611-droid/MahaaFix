const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createNotificationHandlers
} = require("../src/infrastructure/outbox/notification.handlers");

const {
    OUTBOX_EVENT_TYPES
} = require("../src/infrastructure/outbox/outbox-event.types");


function createQuery(result) {
    const query = {
        select() {
            return query;
        },

        session() {
            return query;
        },

        async lean() {
            return result;
        }
    };

    return query;
}


function createTestDependencies({
    job,
    workRecord
} = {}) {

    const writes = [];

    const NotificationModel = {
        async updateOne(filter, update, options) {

            writes.push({
                filter,
                update,
                options
            });

            return {
                matchedCount: 0,
                upsertedCount: 1
            };
        }
    };

    const JobModel = {
        findById() {
            return createQuery(job || null);
        }
    };

    const WorkRecordModel = {
        findById() {
            return createQuery(workRecord || null);
        }
    };

    const handlers = createNotificationHandlers({
        NotificationModel,
        JobModel,
        WorkRecordModel
    });

    return {
        handlers,
        writes
    };
}


const session = {
    id: "test-session"
};


test("all supported event types have handlers", () => {

    const fake = createTestDependencies();

    for (const eventType of OUTBOX_EVENT_TYPES) {

        assert.equal(
            typeof fake.handlers[eventType],
            "function",
            `Missing handler for ${eventType}`
        );
    }
});


test("JOB_ASSIGNED creates notifications for customer and worker", async () => {

    const fake = createTestDependencies();

    const event = {
        _id: "outbox-1",

        eventType: "JOB_ASSIGNED",

        aggregateId: "job-1",

        payload: {
            jobId: "job-1",
            customerId: "customer-1",
            workerId: "worker-1",
            actorId: "admin-1"
        }
    };

    await fake.handlers.JOB_ASSIGNED({
        event,
        session
    });

    assert.equal(fake.writes.length, 2);

    const recipients = fake.writes.map(
        write => write.filter.recipient
    );

    assert.deepEqual(
        recipients,
        ["customer-1", "worker-1"]
    );

    for (const write of fake.writes) {

        assert.equal(
            write.filter.sourceOutboxId,
            "outbox-1"
        );

        assert.equal(
            write.options.session,
            session
        );

        assert.equal(
            write.options.upsert,
            true
        );
    }
});


test("JOB_STATUS_UPDATED does not notify the actor", async () => {

    const fake = createTestDependencies();

    const event = {
        _id: "outbox-2",

        eventType: "JOB_STATUS_UPDATED",

        aggregateId: "job-2",

        payload: {
            jobId: "job-2",
            customerId: "customer-2",
            workerId: "worker-2",
            actorId: "worker-2",
            fromStatus: "Assigned",
            toStatus: "WorkerAccepted"
        }
    };

    await fake.handlers.JOB_STATUS_UPDATED({
        event,
        session
    });

    assert.equal(fake.writes.length, 1);

    assert.equal(
        fake.writes[0].filter.recipient,
        "customer-2"
    );
});


test("COMMENT_CREATED does not notify the commenter", async () => {

    const fake = createTestDependencies({
        workRecord: {
            _id: "record-1",
            worker: "worker-1",
            customer: "customer-1"
        }
    });

    const event = {
        _id: "outbox-3",

        eventType: "COMMENT_CREATED",

        payload: {
            commentId: "comment-1",
            workRecordId: "record-1",
            commentedBy: "worker-1"
        }
    };

    await fake.handlers.COMMENT_CREATED({
        event,
        session
    });

    assert.equal(fake.writes.length, 1);

    assert.equal(
        fake.writes[0].filter.recipient,
        "customer-1"
    );
});


test("WORK_RECORD_CREATED without a customer creates no notification", async () => {

    const fake = createTestDependencies();

    const event = {
        _id: "outbox-4",

        eventType: "WORK_RECORD_CREATED",

        payload: {
            workRecordId: "record-2",
            workerId: "worker-2",
            customerId: null
        }
    };

    await fake.handlers.WORK_RECORD_CREATED({
        event,
        session
    });

    assert.equal(fake.writes.length, 0);
});


test("REVIEW_CREATED uses authoritative WorkRecord recipient", async () => {

    const fake = createTestDependencies({
        workRecord: {
            _id: "record-3",
            worker: "worker-3"
        }
    });

    const event = {
        _id: "outbox-5",

        eventType: "REVIEW_CREATED",

        payload: {
            reviewId: "review-1",
            workRecordId: "record-3",
            reviewedBy: "customer-3",
            rating: 5
        }
    };

    await fake.handlers.REVIEW_CREATED({
        event,
        session
    });

    assert.equal(fake.writes.length, 1);

    assert.equal(
        fake.writes[0].filter.recipient,
        "worker-3"
    );
});


test("missing WorkRecord causes a permanent handler error", async () => {

    const fake = createTestDependencies();

    const event = {
        _id: "outbox-6",

        eventType: "REVIEW_CREATED",

        payload: {
            reviewId: "review-2",
            workRecordId: "missing-record",
            reviewedBy: "customer-4",
            rating: 4
        }
    };

    await assert.rejects(
        fake.handlers.REVIEW_CREATED({
            event,
            session
        }),
        error => error.permanent === true
    );

    assert.equal(fake.writes.length, 0);
});