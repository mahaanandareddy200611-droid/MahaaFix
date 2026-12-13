
require("dotenv").config();

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET ||= "integration-test-secret";

const app = require("../src/app");
const JobService = require("../src/Modules/Job/Job.Services");

const User = require("../src/models/user");
const Job = require("../src/models/job");
const OutBox = require("../src/models/OutBox");
const Idempotancy = require("../src/infrastructure/idempotency/idempotancy.model");

let server;
let baseUrl;
let user;
let token;

const idempotancyKey = "integration-create-job-001";

const jobBody = {
    title: "Electrical repair",
    description: "Testing job creation",
    category: "repair",
    subCategory: "Electrical",

    address: {
        city: "Hyderabad",
        street: "Test Street",
        houseNo: "101",
        newMobile: "9876543210"
    },

    budget: 500,
    beforeMedia: []
};


async function sendCreateJob(key, body = jobBody) {
    const response = await fetch(
        `${baseUrl}/api/v1/jobs/create`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
                "Idempotency-Key": key
            },
            body: JSON.stringify(body)
        }
    );

    return {
        response,
        body: await response.json(),
        replayed:
            response.headers.get("Idempotency-Replayed") === "true"
    };
}


before(async () => {
    assert.ok(
        process.env.MONGO_TEST_URL,
        "MONGO_TEST_URL must point to a separate test database"
    );

    await mongoose.connect(process.env.MONGO_TEST_URL);

    // Transactions require a replica set or sharded cluster.
    const hello = await mongoose.connection.db.admin()
        .command({ hello: 1 });

    assert.ok(
        hello.setName || hello.msg === "isdbgrid",
        "MongoDB must support transactions"
    );

    await Promise.all([
        User.init(),
        Job.init(),
        OutBox.init(),
        Idempotancy.init()
    ]);

    const suffix = `${Date.now()}-${process.pid}`;

    user = await User.create({
        name: "Integration Customer",
        age: 22,
        email: `integration-${suffix}@example.com`,
        password: "test-password-hash",
        mobileNumber: String(9000000000 + (Date.now() % 99999999)),
        role: "customer"
    });

    token = jwt.sign(
        {
            id: user._id.toString(),
            role: user.role,
            name: user.name,
            mobileNumber: user.mobileNumber
        },
        process.env.JWT_SECRET,
        { expiresIn: "10m" }
    );

    server = app.listen(0, "127.0.0.1");

    await new Promise(resolve => server.once("listening", resolve));

    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    if (server) {
        await new Promise(resolve => server.close(resolve));
    }

    if (user) {
        const jobs = await Job.find({
            "customer.userid": user._id
        }).select("_id").lean();

        const jobIds = jobs.map(job => String(job._id));

        await Promise.all([
            OutBox.deleteMany({
                aggregateType: "Job",
                aggregateId: { $in: jobIds }
            }),

            Job.deleteMany({
                "customer.userid": user._id
            }),

            Idempotancy.deleteMany({
                userId: user._id
            }),

            User.deleteOne({
                _id: user._id
            })
        ]);
    }

    await mongoose.disconnect();
});

test("creates a Job and commits its Outbox and Idempotency records", async () => {
    const response = await fetch(
        `${baseUrl}/api/v1/jobs/create`,
        {
            method: "POST",

            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
                "Idempotency-Key": idempotancyKey
            },

            body: JSON.stringify(jobBody)
        }
    );

    const responseBody = await response.json();

    assert.equal(
        response.status,
        201,
        JSON.stringify(responseBody)
    );

    assert.equal(responseBody.success, true);

    const job = await Job.findOne({
        "customer.userid": user._id
    }).lean();

    assert.ok(job, "Job must exist in MongoDB");

    const outbox = await OutBox.findOne({
        eventType: "JOB_CREATED",
        aggregateId: String(job._id)
    }).lean();

    assert.ok(outbox, "Outbox event must exist");

    const idempotency = await Idempotancy.findOne({
        userId: user._id,
        endPoint: "POST:/api/v1/jobs/create",
        idempotancyKey: idempotancyKey
    }).lean();

    assert.ok(idempotency, "Idempotency record must exist");

    assert.equal(idempotency.status, "COMPLETED");
    assert.equal(idempotency.responseStatus, 201);
    assert.ok(idempotency.completedAt);

    assert.equal(
        String(responseBody.data._id),
        String(job._id)
    );
});

test("same key and same payload replays the original response", async () => {
    const key = `${idempotancyKey}-replay`;

    const first = await sendCreateJob(key);
    const second = await sendCreateJob(key);

    assert.equal(first.response.status, 201);
    assert.equal(second.response.status, 201);

    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);

    assert.equal(
        String(first.body.data._id),
        String(second.body.data._id)
    );

    assert.equal(
        await Job.countDocuments({
            "customer.userid": user._id
        }),
        2 // One from the first test, one from this test.
    );

    assert.equal(
        await Idempotancy.countDocuments({
            userId: user._id,
            idempotancyKey: key
        }),
        1
    );
});


test("same key with a different payload returns 409", async () => {
    const key = `${idempotancyKey}-conflict`;

    const first = await sendCreateJob(key);

    const changedBody = {
        ...jobBody,
        description: "A different repair request"
    };

    const second = await sendCreateJob(key, changedBody);

    assert.equal(first.response.status, 201);
    assert.equal(second.response.status, 409);

    assert.equal(
        await Idempotancy.countDocuments({
            userId: user._id,
            idempotancyKey: key
        }),
        1
    );

    assert.equal(
        await Job.countDocuments({
            "customer.userid": user._id
        }),
        3 // First test + replay test + this test.
    );
});


test("two simultaneous identical requests create only one Job", async () => {
    const key = `${idempotancyKey}-concurrent`;

    const results = await Promise.all([
        sendCreateJob(key),
        sendCreateJob(key)
    ]);

    assert.deepEqual(
        results.map(item => item.response.status).sort(),
        [201, 201]
    );

    assert.equal(
        results.filter(item => item.replayed).length,
        1
    );

    assert.equal(
        String(results[0].body.data._id),
        String(results[1].body.data._id)
    );

    assert.equal(
        await Idempotancy.countDocuments({
            userId: user._id,
            idempotancyKey: key
        }),
        1
    );

    assert.equal(
        await Job.countDocuments({
            "customer.userid": user._id
        }),
        4 // Exactly one additional Job.
    );
});


test("Outbox failure rolls back Job and Idempotency writes", async () => {
    const key = `${idempotancyKey}-rollback`;

    const jobsBefore = await Job.countDocuments({
        "customer.userid": user._id
    });

    const outboxBefore = await OutBox.countDocuments({
        eventType: "JOB_CREATED",
        "payload.customerId": String(user._id)
    });

    const originalCreate = OutBox.create;

    try {
        // Inject a failure at the Outbox persistence boundary.
        OutBox.create = async function (documents, options) {
            if (documents[0]?.eventType === "JOB_CREATED") {
                throw new Error("Forced Outbox failure for test");
            }

            return originalCreate.call(this, documents, options);
        };

        const result = await sendCreateJob(key);

        assert.equal(result.response.status, 500);

    } finally {
        // Always restore the original Mongoose method.
        OutBox.create = originalCreate;
    }

    assert.equal(
        await Job.countDocuments({
            "customer.userid": user._id
        }),
        jobsBefore,
        "Job must be rolled back"
    );

    assert.equal(
        await OutBox.countDocuments({
            eventType: "JOB_CREATED",
            "payload.customerId": String(user._id)
        }),
        outboxBefore,
        "Outbox event must not exist"
    );

    assert.equal(
        await Idempotancy.countDocuments({
            userId: user._id,
            idempotancyKey: key
        }),
        0,
        "Idempotency record must be rolled back"
    );
});


test("only one competing Job transition can commit", async () => {
    const job = await Job.create({
        title: "Concurrent transition test",
        description: "Testing competing state transitions",
        category: "repair",
        subCategory: "Electrical",

        status: "WaitingCustomerApproval",

        address: {
            city: "Hyderabad",
            street: "Test Street",
            houseNo: "102",
            newMobile: "9876543210"
        },

        customer: {
            userid: user._id,
            name: user.name,
            mobileNumber: user.mobileNumber
        },

        visualProofs: {
            beforeMedia: []
        },

        payments: {
            budget: 500
        }
    });

    // Both operations start from the same previously read state.
    const results = await Promise.allSettled([
        JobService.updateStatus(
            job,
            user,
            "InProgress"
        ),

        JobService.updateStatus(
            job,
            user,
            "TemporaryFixApproved"
        )
    ]);

    const succeeded = results.filter(
        result => result.status === "fulfilled"
    );

    const failed = results.filter(
        result => result.status === "rejected"
    );

    assert.equal(succeeded.length, 1);
    assert.equal(failed.length, 1);

    assert.equal(failed[0].reason.statusCode, 409);

    const savedJob = await Job.findById(job._id);

    assert.ok(
        ["InProgress", "TemporaryFixApproved"]
            .includes(savedJob.status)
    );

    const events = await OutBox.countDocuments({
        aggregateType: "Job",
        aggregateId: String(job._id),
        eventType: "JOB_STATUS_UPDATED"
    });

    assert.equal(events, 1);
});
