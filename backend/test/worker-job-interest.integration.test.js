require("dotenv").config();
const { randomInt } = require("node:crypto");

process.env.JWT_SECRET ||= "mahaafix-worker-interest-test-secret";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");


// ============================================================================
// APPLICATION AND MODELS
// ============================================================================

const app = require("../src/app");

const User = require("../src/models/user");
const Job = require("../src/models/job");

const WorkerJobRequest =
    require("../src/models/WorkerJobRequest");

const OutBox = require("../src/models/OutBox");

const Idempotancy = require(
    "../src/infrastructure/idempotency/idempotancy.model"
);

const {
    OUTBOX_EVENT_TYPES
} = require(
    "../src/infrastructure/outbox/outbox-event.types"
);


// ============================================================================
// TEST CONFIGURATION
// ============================================================================

const TEST_RUN_ID = `${Date.now()}-${process.pid}`;

const JWT_SECRET = process.env.JWT_SECRET;

let server;
let baseUrl;

let createdUsers = [];
let createdJobs = [];

let userCounter = 0;
let keyCounter = 0;

let allowedAdminEmails = [];
let allowedOperatorEmails = [];


// ============================================================================
// GENERAL HELPERS
// ============================================================================

function nextKey(prefix = "worker-interest") {

    keyCounter++;

    return `${prefix}-${TEST_RUN_ID}-${keyCounter}`;
}


// function nextMobileNumber() {

//     userCounter++;

//     return String(
//         9000000000 + (userCounter % 99999999)
//     );
// }


function createToken(user, options = {}) {

    const payload = {

        id: String(user._id),

        role: user.role,

        email: user.email,

        name: user.name,

        mobileNumber: user.mobileNumber
    };

    return jwt.sign(
        payload,
        JWT_SECRET,
        options
    );
}


// ============================================================================
// USER FIXTURES
// ============================================================================

async function createTestUser(
    role,
    {
        email,
        online = false,
        heartbeat = null,
        allowlistedAdmin = true,
        mobileNumber    
    } = {}
) {

    userCounter++;

    const uniqueEmail =
        email ||
        `${role}-${TEST_RUN_ID}-${userCounter}@example.com`;

    const user = await User.create({

        name: `Integration ${role} ${userCounter}`,

        age: 22,

        email: uniqueEmail,

        password: "test-password-hash",

        mobileNumber:
    mobileNumber ?? `9${randomInt(100000000, 1000000000)}`,

        role,

        isOnline: online,

        lastHeartbeat: heartbeat
    });

    createdUsers.push(user);

    if (role === "admin" && allowlistedAdmin) {

        allowedAdminEmails.push(user.email);

        process.env.ADMIN_EMAIL =
            allowedAdminEmails.join(",");
    }
    if (role === "operator") {

    allowedOperatorEmails.push(user.email);

    process.env.OPERATOR_EMAIL =
        allowedOperatorEmails.join(",");
}

    return user;
}


async function makeWorkerOnline(worker) {

    const heartbeat = new Date();

    await User.updateOne(
        {
            _id: worker._id
        },
        {
            $set: {
                isOnline: true,
                lastHeartbeat: heartbeat
            }
        }
    );

    worker.isOnline = true;
    worker.lastHeartbeat = heartbeat;

    return worker;
}


// ============================================================================
// JOB FIXTURES
// ============================================================================

async function createTestJob({
    customer = null,
    status = "Created",
    worker = null
} = {}) {

    if (!customer) {
        customer = await createTestUser("customer");
    }

    const job = await Job.create({

        title: "Integration test electrical repair",

        description:
            "Testing worker interest and assignment workflow",

        category: "repair",

        subCategory: "Electrical",

        status,

        address: {

            city: "Hyderabad",

            street: "PRIVATE_TEST_STREET",

            colony: "PRIVATE_TEST_COLONY",

            houseNo: "PRIVATE_HOUSE_101",

            landMark: "PRIVATE_LANDMARK",

            newMobile: "9876543210"
        },

        customer: {

            userid: customer._id,

            name: customer.name,

            mobileNumber: customer.mobileNumber
        },

        worker: worker ? {

            workerid: worker._id,

            name: worker.name,

            mobileNumber: worker.mobileNumber

        } : null,

        visualProofs: {
            beforeMedia: [],
            afterMedia: []
        },

        payments: {
            budget: 500,
            paymentStatus: "Pending"
        }
    });

    createdJobs.push(job);

    return job;
}


// ============================================================================
// HTTP CLIENT
// ============================================================================

async function apiRequest({

    method = "GET",

    path,

    actor = null,

    tokenValue = undefined,

    body = undefined,

    rawBody = undefined,

    idempotencyKey = undefined,

    extraHeaders = {}

}) {

    const headers = {
        ...extraHeaders
    };

    if (actor) {

        headers.Authorization =
            `Bearer ${createToken(actor)}`;

    } else if (tokenValue !== undefined) {

        if (tokenValue !== null) {
            headers.Authorization = tokenValue;
        }
    }

    if (body !== undefined || rawBody !== undefined) {

        headers["Content-Type"] = "application/json";
    }

    if (idempotencyKey !== undefined) {

        headers["Idempotency-Key"] =
            idempotencyKey;
    }

    const options = {
        method,
        headers
    };

    if (rawBody !== undefined) {

        options.body = rawBody;

    } else if (body !== undefined) {

        options.body = JSON.stringify(body);
    }

    const response = await fetch(
        `${baseUrl}${path}`,
        options
    );

    let responseBody;

    try {

        responseBody = await response.json();

    } catch {

        responseBody = null;
    }

    return {

        status: response.status,

        body: responseBody,

        replayed:
            response.headers.get(
                "Idempotency-Replayed"
            ) === "true",

        headers: response.headers
    };
}


// ============================================================================
// FEATURE HELPERS
// ============================================================================

async function expressInterest(
    job,
    worker,
    {
        message = "I am interested in this job",
        key = nextKey()
    } = {}
) {

    return apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: worker,

        idempotencyKey: key,

        body: {
            message
        }
    });
}


async function assignWorker(
    job,
    admin,
    worker,
    key = nextKey()
) {

    return apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/assign`,

        actor: admin,

        idempotencyKey: key,

        body: {
            workerid: String(worker._id)
        }
    });
}


async function acceptJob(
    job,
    worker,
    key = nextKey()
) {

    return apiRequest({

        method: "PATCH",

        path: `/api/v1/jobs/${job._id}/accepted`,

        actor: worker,

        idempotencyKey: key
    });
}


async function rejectJob(
    job,
    worker,
    key = nextKey()
) {

    return apiRequest({

        method: "PATCH",

        path: `/api/v1/jobs/${job._id}/reject`,

        actor: worker,

        idempotencyKey: key
    });
}


async function findInterest(job, worker) {

    return WorkerJobRequest.findOne({

        job: job._id,

        worker: worker._id

    }).lean();
}


async function countJobEvents(job, eventType) {

    return OutBox.countDocuments({

        aggregateType: "Job",

        aggregateId: String(job._id),

        eventType
    });
}


async function countWorkerInterests(job) {

    return WorkerJobRequest.countDocuments({

        job: job._id
    });
}


async function getSavedJob(job) {

    return Job.findById(job._id).lean();
}


async function assertJobStatus(job, expectedStatus) {

    const saved = await getSavedJob(job);

    assert.equal(
        saved.status,
        expectedStatus
    );

    return saved;
}


async function assertAssignedWorker(job, worker) {

    const saved = await getSavedJob(job);

    assert.equal(saved.status, "Assigned");

    assert.equal(
        String(saved.worker.workerid),
        String(worker._id)
    );

    return saved;
}


// ============================================================================
// OUTBOX FAILURE INJECTION
// ============================================================================

function failOutboxEvent(eventType) {

    const originalCreate = OutBox.create;

    OutBox.create = async function (documents, options) {

        const firstDocument = Array.isArray(documents)
            ? documents[0]
            : documents;

        if (firstDocument?.eventType === eventType) {

            throw new Error(
                `Forced Outbox failure: ${eventType}`
            );
        }

        return originalCreate.call(
            this,
            documents,
            options
        );
    };

    return function restore() {

        OutBox.create = originalCreate;
    };
}


// ============================================================================
// IDEMPOTENCY COUNT
// ============================================================================

async function countIdempotencyRecords(user, key) {

    return Idempotancy.countDocuments({

        userId: user._id,

        idempotancyKey: key
    });
}


// ============================================================================
// DATABASE SETUP
// ============================================================================

before(async () => {

    assert.ok(
        process.env.MONGO_TEST_URL,

        "MONGO_TEST_URL is required. Never use the production database."
    );

    await mongoose.connect(
        process.env.MONGO_TEST_URL
    );

    // MongoDB transactions require replica-set support.
    const hello = await mongoose.connection.db
        .admin()
        .command({
            hello: 1
        });

    assert.ok(
        hello.setName || hello.msg === "isdbgrid",

        "MongoDB must run as a replica set or sharded cluster"
    );

    await Promise.all([

        User.init(),

        Job.init(),

        WorkerJobRequest.init(),

        OutBox.init(),

        Idempotancy.init()
    ]);

    // Confirm compound unique index.
    const indexes = await WorkerJobRequest.collection
        .indexes();

    const uniqueIndex = indexes.find(index =>

        index.key?.job === 1 &&
        index.key?.worker === 1 &&
        index.unique === true
    );

    assert.ok(
        uniqueIndex,

        "Unique { job: 1, worker: 1 } index is required"
    );

    server = app.listen(0, "127.0.0.1");

    await new Promise(resolve => {

        server.once("listening", resolve);
    });

    baseUrl =
        `http://127.0.0.1:${server.address().port}`;
});


// ============================================================================
// DATABASE CLEANUP
// ============================================================================

after(async () => {

    try {

        if (server) {

            server.closeAllConnections?.();

            await new Promise(resolve => {

                server.close(resolve);
            });
        }

        const userIds = createdUsers.map(
            user => user._id
        );

        const jobIds = createdJobs.map(
            job => job._id
        );

        const jobIdStrings = jobIds.map(
            id => String(id)
        );

        await Promise.all([

            WorkerJobRequest.deleteMany({

                $or: [

                    { job: { $in: jobIds } },

                    { worker: { $in: userIds } }
                ]
            }),

            OutBox.deleteMany({

                aggregateType: "Job",

                aggregateId: {
                    $in: jobIdStrings
                }
            }),

            Idempotancy.deleteMany({

                userId: {
                    $in: userIds
                }
            }),

            Job.deleteMany({

                _id: {
                    $in: jobIds
                }
            }),

            User.deleteMany({

                _id: {
                    $in: userIds
                }
            })
        ]);

    } finally {

        await mongoose.disconnect();
    }
});


// ============================================================================
// TEST 1 — AUTHENTICATION
// ============================================================================

test("authentication rejects missing authorization header", async () => {

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/my-interests"
    });

    assert.equal(result.status, 401);
});


test("authentication rejects invalid authorization format", async () => {

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/my-interests",

        tokenValue: "Basic invalid-token"
    });

    assert.equal(result.status, 401);
});


test("authentication rejects invalid JWT", async () => {

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/my-interests",

        tokenValue: "Bearer invalid.jwt.value"
    });

    assert.equal(result.status, 401);
});


test("authentication rejects expired JWT", async () => {

    const expiredToken = jwt.sign(
        {
            id: new mongoose.Types.ObjectId().toString(),
            role: "worker"
        },
        JWT_SECRET,
        {
            expiresIn: "-1s"
        }
    );

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/my-interests",

        tokenValue: `Bearer ${expiredToken}`
    });

    assert.equal(result.status, 401);
});


// ============================================================================
// TEST 2 — AUTHORIZATION
// ============================================================================

test("customer cannot express worker interest", async () => {

    const customer = await createTestUser("customer");

    const job = await createTestJob({
        customer
    });

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: customer,

        idempotencyKey: nextKey(),

        body: {}
    });

    assert.equal(result.status, 403);

    assert.equal(
        await countWorkerInterests(job),
        0
    );
});


test("administrator cannot express worker interest", async () => {

    const admin = await createTestUser("admin");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: admin,

        idempotencyKey: nextKey(),

        body: {}
    });

    assert.equal(result.status, 403);
});


test("worker cannot assign a job", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/assign`,

        actor: worker,

        idempotencyKey: nextKey(),

        body: {
            workerid: String(worker._id)
        }
    });

    assert.equal(result.status, 403);

    await assertJobStatus(job, "Created");
});


test("worker cannot inspect administrator interest listing", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "GET",

        path: `/api/v1/jobs/${job._id}/interests`,

        actor: worker
    });

    assert.equal(result.status, 403);
});


test("customer cannot inspect another job's interested workers", async () => {

    const customer = await createTestUser("customer");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "GET",

        path: `/api/v1/jobs/${job._id}/interests`,

        actor: customer
    });

    assert.equal(result.status, 403);
});


test("administrator outside ADMIN_EMAIL allowlist is rejected", async () => {

    const admin = await createTestUser(
        "admin",
        {
            allowlistedAdmin: false
        }
    );

    const job = await createTestJob();

    const result = await apiRequest({

        method: "GET",

        path: `/api/v1/jobs/${job._id}/interests`,

        actor: admin
    });

    assert.equal(result.status, 403);
});


// ============================================================================
// TEST 3 — JOB ID VALIDATION
// ============================================================================

test("invalid Job ObjectId returns 400", async () => {

    const worker = await createTestUser("worker");

    const result = await apiRequest({

        method: "POST",

        path: "/api/v1/jobs/not-a-valid-object-id/interest",

        actor: worker,

        idempotencyKey: nextKey(),

        body: {}
    });

    assert.equal(result.status, 400);
});


test("non-existing Job returns 404", async () => {

    const worker = await createTestUser("worker");

    const missingJobId =
        new mongoose.Types.ObjectId();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${missingJobId}/interest`,

        actor: worker,

        idempotencyKey: nextKey(),

        body: {}
    });

    assert.equal(result.status, 404);
});


// ============================================================================
// TEST 4 — WORKER EXPRESSES INTEREST
// ============================================================================

test("worker expresses interest successfully", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const key = nextKey();

    const result = await expressInterest(
        job,
        worker,
        {
            key,
            message: "I have electrical repair experience"
        }
    );

    assert.equal(
        result.status,
        201,
        JSON.stringify(result.body)
    );

    assert.equal(result.body.success, true);

    const request = await findInterest(job, worker);

    assert.ok(request);

    assert.equal(request.status, "Pending");

    assert.equal(
        request.message,
        "I have electrical repair experience"
    );

    const savedJob = await getSavedJob(job);

    assert.equal(savedJob.status, "Created");

    assert.ok(!savedJob.worker?.workerid);

    assert.equal(
        await countJobEvents(job, "JOB_WORKER_INTERESTED"),
        1
    );

    assert.equal(
        await countIdempotencyRecords(worker, key),
        1
    );
});


test("worker interest does not trust submitted workerId", async () => {

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: workerA,

        idempotencyKey: nextKey(),

        body: {
            workerId: String(workerB._id),
            message: "I am interested"
        }
    });

    assert.equal(result.status, 201);

    const request = await WorkerJobRequest.findOne({
        job: job._id
    }).lean();

    assert.equal(
        String(request.worker),
        String(workerA._id)
    );
});


test("worker account missing from database cannot express interest", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const token = createToken(worker);

    await User.deleteOne({
        _id: worker._id
    });

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        tokenValue: `Bearer ${token}`,

        idempotencyKey: nextKey(),

        body: {}
    });

    assert.equal(result.status, 403);

    assert.equal(
        await countWorkerInterests(job),
        0
    );
});


test("interest message must be a string", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: worker,

        idempotencyKey: nextKey(),

        body: {
            message: 12345
        }
    });

    assert.equal(result.status, 400);

    assert.equal(
        await countWorkerInterests(job),
        0
    );
});


test("interest message cannot exceed 500 characters", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await expressInterest(
        job,
        worker,
        {
            message: "A".repeat(501)
        }
    );

    assert.equal(result.status, 400);

    assert.equal(
        await countWorkerInterests(job),
        0
    );
});


test("interest message is trimmed", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await expressInterest(
        job,
        worker,
        {
            message: "   Electrical repair   "
        }
    );

    assert.equal(result.status, 201);

    const request = await findInterest(job, worker);

    assert.equal(
        request.message,
        "Electrical repair"
    );
});


test("worker cannot express interest in an already assigned Job", async () => {

    const worker = await createTestUser("worker");

    const assignedWorker = await createTestUser("worker");

    const job = await createTestJob({

        status: "Assigned",

        worker: assignedWorker
    });

    const result = await expressInterest(
        job,
        worker
    );

    assert.equal(result.status, 409);

    assert.equal(
        await countWorkerInterests(job),
        0
    );
});


test("worker cannot express interest in a verified Job", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob({

        status: "Verified"
    });

    const result = await expressInterest(
        job,
        worker
    );

    assert.equal(result.status, 409);
});


// ============================================================================
// TEST 5 — DUPLICATE INTEREST
// ============================================================================

test("same worker cannot express interest twice with different keys", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const first = await expressInterest(
        job,
        worker
    );

    const second = await expressInterest(
        job,
        worker
    );

    assert.equal(first.status, 201);

    assert.equal(second.status, 409);

    assert.equal(
        await countWorkerInterests(job),
        1
    );

    assert.equal(
        await countJobEvents(job, "JOB_WORKER_INTERESTED"),
        1
    );
});


test("same interest request and same idempotency key replay successfully", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const key = nextKey();

    const first = await expressInterest(
        job,
        worker,
        {
            key,
            message: "Interested"
        }
    );

    const second = await expressInterest(
        job,
        worker,
        {
            key,
            message: "Interested"
        }
    );

    assert.equal(first.status, 201);

    assert.equal(second.status, 201);

    assert.equal(second.replayed, true);

    assert.equal(
        first.body.data._id,
        second.body.data._id
    );

    assert.equal(
        await countWorkerInterests(job),
        1
    );

    assert.equal(
        await countJobEvents(job, "JOB_WORKER_INTERESTED"),
        1
    );
});


test("same idempotency key with different message returns 409", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const key = nextKey();

    const first = await expressInterest(
        job,
        worker,
        {
            key,
            message: "First message"
        }
    );

    const second = await expressInterest(
        job,
        worker,
        {
            key,
            message: "Different message"
        }
    );

    assert.equal(first.status, 201);

    assert.equal(second.status, 409);

    assert.equal(
        await countWorkerInterests(job),
        1
    );
});


test("two simultaneous duplicate interest requests create one record", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const results = await Promise.all([

        expressInterest(job, worker),

        expressInterest(job, worker)
    ]);

    const statuses = results
        .map(result => result.status)
        .sort();

    assert.deepEqual(
        statuses,
        [201, 409]
    );

    assert.equal(
        await countWorkerInterests(job),
        1
    );
});


test("two different workers can express interest in the same Job concurrently", async () => {

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    const job = await createTestJob();

    const results = await Promise.all([

        expressInterest(job, workerA),

        expressInterest(job, workerB)
    ]);

    assert.deepEqual(
        results.map(result => result.status).sort(),
        [201, 201]
    );

    assert.equal(
        await countWorkerInterests(job),
        2
    );

    await assertJobStatus(job, "Created");
});


// ============================================================================
// TEST 6 — WORKER INTEREST HISTORY
// ============================================================================

test("worker can view only their own interest history", async () => {

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    const jobA = await createTestJob();

    const jobB = await createTestJob();

    await expressInterest(jobA, workerA);

    await expressInterest(jobB, workerB);

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/my-interests",

        actor: workerA
    });

    assert.equal(
        result.status,
        200,
        JSON.stringify(result.body)
    );

    assert.equal(result.body.success, true);

    assert.equal(result.body.data.length, 1);

    assert.equal(
        String(result.body.data[0].worker),
        String(workerA._id)
    );

    assert.equal(
        String(result.body.data[0].job._id),
        String(jobA._id)
    );

    assert.notEqual(
        String(result.body.data[0].job._id),
        String(jobB._id)
    );
});


test("customer cannot view worker interest history", async () => {

    const customer = await createTestUser("customer");

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/my-interests",

        actor: customer
    });

    assert.equal(result.status, 403);
});


test("worker interest history does not expose private Job address", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    await expressInterest(job, worker);

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/my-interests",

        actor: worker
    });

    assert.equal(result.status, 200);

    const returnedJob = result.body.data[0].job;

    assert.equal(
        returnedJob.address.city,
        "Hyderabad"
    );

    assert.equal(
        returnedJob.address.street,
        undefined
    );

    assert.equal(
        returnedJob.address.houseNo,
        undefined
    );

    assert.equal(
        returnedJob.customer,
        undefined
    );
});


test("worker interest pagination handles invalid page safely", async () => {

    const worker = await createTestUser("worker");

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/my-interests?page=-5",

        actor: worker
    });

    assert.equal(result.status, 200);

    assert.deepEqual(result.body.data, []);
});


// ============================================================================
// TEST 7 — ADMIN INTEREST LISTING
// ============================================================================

test("administrator can view interested workers", async () => {

    const admin = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    const result = await apiRequest({

        method: "GET",

        path: `/api/v1/jobs/${job._id}/interests`,

        actor: admin
    });

    assert.equal(
        result.status,
        200,
        JSON.stringify(result.body)
    );

    assert.equal(result.body.data.length, 2);

    const returnedWorkers = result.body.data.map(
        item => String(item.worker._id)
    );

    assert.ok(
        returnedWorkers.includes(String(workerA._id))
    );

    assert.ok(
        returnedWorkers.includes(String(workerB._id))
    );
});


test("administrator listing shows Pending and Closed workers after assignment", async () => {

    const admin = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    await makeWorkerOnline(workerA);

    await makeWorkerOnline(workerB);

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    const assignment = await assignWorker(
        job,
        admin,
        workerA
    );

    assert.equal(assignment.status, 200);

    const result = await apiRequest({

        method: "GET",

        path: `/api/v1/jobs/${job._id}/interests`,

        actor: admin
    });

    assert.equal(result.status, 200);

    assert.equal(result.body.data.length, 2);

    const statuses = result.body.data.map(
        item => item.status
    );

    assert.ok(statuses.includes("Pending"));

    assert.ok(statuses.includes("Closed"));
});


// ============================================================================
// TEST 8 — ASSIGNMENT VALIDATION
// ============================================================================

test("administrator can directly assign an online worker without an interest record", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    const result = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(
        result.status,
        200,
        JSON.stringify(result.body)
    );

    const savedJob = await assertAssignedWorker(
        job,
        worker
    );

    assert.equal(
        await WorkerJobRequest.countDocuments({
            job: job._id,
            worker: worker._id
        }),
        0
    );

    assert.equal(
        await countJobEvents(job, "JOB_ASSIGNED"),
        1
    );
});


test("invalid worker ObjectId is rejected", async () => {

    const admin = await createTestUser("admin");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/assign`,

        actor: admin,

        idempotencyKey: nextKey(),

        body: {
            workerid: "invalid-worker-id"
        }
    });

    assert.equal(result.status, 400);

    await assertJobStatus(job, "Created");
});


test("missing workerid is rejected", async () => {

    const admin = await createTestUser("admin");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/assign`,

        actor: admin,

        idempotencyKey: nextKey(),

        body: {}
    });

    assert.equal(result.status, 400);
});


test("offline worker cannot be assigned", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker", {
        online: false
    });

    const job = await createTestJob();

    await expressInterest(job, worker);

    const result = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(result.status, 409);

    await assertJobStatus(job, "Created");

    const request = await findInterest(job, worker);

    assert.equal(request.status, "Pending");
});


test("worker with stale heartbeat cannot be assigned", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker", {

        online: true,

        heartbeat: new Date(Date.now() - 10 * 60 * 1000)
    });

    const job = await createTestJob();

    await expressInterest(job, worker);

    const result = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(result.status, 409);

    await assertJobStatus(job, "Created");
});


test("worker without heartbeat cannot be assigned", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker", {

        online: true,

        heartbeat: null
    });

    const job = await createTestJob();

    await expressInterest(job, worker);

    const result = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(result.status, 409);
});


test("worker account deleted after expressing interest cannot be assigned", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    await expressInterest(job, worker);

    await User.deleteOne({
        _id: worker._id
    });

    const result = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(result.status, 404);

    await assertJobStatus(job, "Created");
});


test("cannot assign a Job that is no longer Created", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    await expressInterest(job, worker);

    await Job.updateOne(
        {
            _id: job._id
        },
        {
            $set: {
                status: "Assigned"
            }
        }
    );

    const result = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(result.status, 409);
});


// ============================================================================
// TEST 9 — SUCCESSFUL ASSIGNMENT
// ============================================================================

test("assignment selects one interested worker and closes all others", async () => {

    const admin = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    const workerC = await createTestUser("worker");

    await Promise.all([
        makeWorkerOnline(workerA),
        makeWorkerOnline(workerB),
        makeWorkerOnline(workerC)
    ]);

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    await expressInterest(job, workerC);

    const result = await assignWorker(
        job,
        admin,
        workerA
    );

    assert.equal(
        result.status,
        200,
        JSON.stringify(result.body)
    );

    await assertAssignedWorker(job, workerA);

    const requestA = await findInterest(job, workerA);

    const requestB = await findInterest(job, workerB);

    const requestC = await findInterest(job, workerC);

    assert.equal(requestA.status, "Pending");

    assert.equal(requestB.status, "Closed");

    assert.equal(requestC.status, "Closed");

    assert.equal(
        await countJobEvents(job, "JOB_ASSIGNED"),
        1
    );
});


test("assignment requires idempotency key", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    await expressInterest(job, worker);

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/assign`,

        actor: admin,

        body: {
            workerid: String(worker._id)
        }
    });

    assert.equal(result.status, 400);

    await assertJobStatus(job, "Created");
});


test("assignment replay does not create duplicate Outbox events", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    await expressInterest(job, worker);

    const key = nextKey();

    const first = await assignWorker(
        job,
        admin,
        worker,
        key
    );

    const second = await assignWorker(
        job,
        admin,
        worker,
        key
    );

    assert.equal(first.status, 200);

    assert.equal(second.status, 200);

    assert.equal(second.replayed, true);

    assert.equal(
        await countJobEvents(job, "JOB_ASSIGNED"),
        1
    );
});


test("same assignment idempotency key with different worker returns 409", async () => {

    const admin = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    await makeWorkerOnline(workerA);

    await makeWorkerOnline(workerB);

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    const key = nextKey();

    const first = await assignWorker(
        job,
        admin,
        workerA,
        key
    );

    const second = await assignWorker(
        job,
        admin,
        workerB,
        key
    );

    assert.equal(first.status, 200);

    assert.equal(second.status, 409);

    const saved = await getSavedJob(job);

    assert.equal(
        String(saved.worker.workerid),
        String(workerA._id)
    );

    assert.equal(
        await countJobEvents(job, "JOB_ASSIGNED"),
        1
    );
});


test("two administrators cannot assign two workers to the same Job", async () => {

    const adminA = await createTestUser("admin");

    const adminB = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    await makeWorkerOnline(workerA);

    await makeWorkerOnline(workerB);

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    const results = await Promise.all([

        assignWorker(job, adminA, workerA),

        assignWorker(job, adminB, workerB)
    ]);

    assert.deepEqual(
        results.map(result => result.status).sort(),
        [200, 409]
    );

    const savedJob = await getSavedJob(job);

    assert.equal(savedJob.status, "Assigned");

    assert.ok(
        [
            String(workerA._id),
            String(workerB._id)
        ].includes(String(savedJob.worker.workerid))
    );

    assert.equal(
        await countJobEvents(job, "JOB_ASSIGNED"),
        1
    );
});


// ============================================================================
// TEST 10 — ACCEPTANCE
// ============================================================================

test("assigned worker can accept the Job", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    await expressInterest(job, worker);

    const assignment = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(assignment.status, 200);

    const result = await acceptJob(
        job,
        worker
    );

    assert.equal(
        result.status,
        200,
        JSON.stringify(result.body)
    );

    await assertJobStatus(
        job,
        "WorkerAccepted"
    );

    const request = await findInterest(job, worker);

    assert.equal(request.status, "Accepted");

    assert.equal(
        await countJobEvents(job, "JOB_ACCEPTED"),
        1
    );
});


test("another worker cannot accept the assigned Job", async () => {

    const admin = await createTestUser("admin");

    const assignedWorker = await createTestUser("worker");

    const otherWorker = await createTestUser("worker");

    await makeWorkerOnline(assignedWorker);

    const job = await createTestJob();

    await expressInterest(job, assignedWorker);

    await expressInterest(job, otherWorker);

    await assignWorker(job, admin, assignedWorker);

    const result = await acceptJob(
        job,
        otherWorker
    );

    assert.equal(result.status, 409);

    await assertJobStatus(job, "Assigned");

    assert.equal(
        await countJobEvents(job, "JOB_ACCEPTED"),
        0
    );
});


test("customer cannot accept a Job", async () => {

    const admin = await createTestUser("admin");

    const customer = await createTestUser("customer");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob({
        customer
    });

    await expressInterest(job, worker);

    await assignWorker(job, admin, worker);

    const result = await apiRequest({

        method: "PATCH",

        path: `/api/v1/jobs/${job._id}/accepted`,

        actor: customer,

        idempotencyKey: nextKey()
    });

    assert.equal(result.status, 403);

    await assertJobStatus(job, "Assigned");
});


test("worker cannot accept the same Job twice using a new key", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    await expressInterest(job, worker);

    await assignWorker(job, admin, worker);

    const first = await acceptJob(job, worker);

    const second = await acceptJob(job, worker);

    assert.equal(first.status, 200);

    assert.equal(second.status, 409);

    assert.equal(
        await countJobEvents(job, "JOB_ACCEPTED"),
        1
    );
});


test("directly assigned worker can accept without an interest record", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    // Direct assignment: no WorkerJobRequest.
    const assignment = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(assignment.status, 200);

    assert.equal(
        await countWorkerInterests(job),
        0
    );

    const result = await acceptJob(job, worker);

    assert.equal(
        result.status,
        200,
        JSON.stringify(result.body)
    );

    await assertJobStatus(
        job,
        "WorkerAccepted"
    );

    assert.equal(
        await countWorkerInterests(job),
        0
    );

    assert.equal(
        await countJobEvents(job, "JOB_ACCEPTED"),
        1
    );
});


// ============================================================================
// TEST 11 — REJECTION AND REASSIGNMENT
// ============================================================================

test("assigned worker can reject and make Job available again", async () => {

    const admin = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    await makeWorkerOnline(workerA);

    await makeWorkerOnline(workerB);

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    await assignWorker(job, admin, workerA);

    const result = await rejectJob(
        job,
        workerA
    );

    assert.equal(
        result.status,
        200,
        JSON.stringify(result.body)
    );

    const savedJob = await getSavedJob(job);

    assert.equal(savedJob.status, "Created");

    assert.ok(!savedJob.worker?.workerid);

    const requestA = await findInterest(job, workerA);

    const requestB = await findInterest(job, workerB);

    assert.equal(requestA.status, "Rejected");

    assert.equal(requestB.status, "Pending");

    assert.equal(
        await countJobEvents(job, "JOB_REJECTED"),
        1
    );
});


test("administrator can reassign Job to a previously closed candidate", async () => {

    const admin = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    await makeWorkerOnline(workerA);

    await makeWorkerOnline(workerB);

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    // First assignment: A selected, B closed.
    const firstAssignment = await assignWorker(
        job,
        admin,
        workerA
    );

    assert.equal(firstAssignment.status, 200);

    const requestBBeforeRejection =
        await findInterest(job, workerB);

    assert.equal(
        requestBBeforeRejection.status,
        "Closed"
    );

    // A rejects: B must become Pending again.
    const rejection = await rejectJob(
        job,
        workerA
    );

    assert.equal(rejection.status, 200);

    const requestA = await findInterest(job, workerA);

    const requestBAfterRejection =
        await findInterest(job, workerB);

    assert.equal(requestA.status, "Rejected");

    assert.equal(
        requestBAfterRejection.status,
        "Pending"
    );

    // Admin assigns B.
    const reassignment = await assignWorker(
        job,
        admin,
        workerB
    );

    assert.equal(
        reassignment.status,
        200,
        JSON.stringify(reassignment.body)
    );

    await assertAssignedWorker(job, workerB);

    const finalRequestA = await findInterest(job, workerA);

    const finalRequestB = await findInterest(job, workerB);

    assert.equal(finalRequestA.status, "Rejected");

    assert.equal(finalRequestB.status, "Pending");

    assert.equal(
        await countJobEvents(job, "JOB_ASSIGNED"),
        2
    );

    assert.equal(
        await countJobEvents(job, "JOB_REJECTED"),
        1
    );
});


test("wrong worker cannot reject assigned Job", async () => {

    const admin = await createTestUser("admin");

    const assignedWorker = await createTestUser("worker");

    const otherWorker = await createTestUser("worker");

    await makeWorkerOnline(assignedWorker);

    const job = await createTestJob();

    await expressInterest(job, assignedWorker);

    await assignWorker(job, admin, assignedWorker);

    const result = await rejectJob(
        job,
        otherWorker
    );

    assert.equal(result.status, 409);

    await assertJobStatus(job, "Assigned");

    assert.equal(
        await countJobEvents(job, "JOB_REJECTED"),
        0
    );
});


test("rejected worker cannot reject the same Job again using a new key", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    await expressInterest(job, worker);

    await assignWorker(job, admin, worker);

    const first = await rejectJob(job, worker);

    const second = await rejectJob(job, worker);

    assert.equal(first.status, 200);

    assert.equal(second.status, 409);

    assert.equal(
        await countJobEvents(job, "JOB_REJECTED"),
        1
    );
});


test("directly assigned worker can reject without an interest record", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    // Direct assignment: no WorkerJobRequest.
    const assignment = await assignWorker(
        job,
        admin,
        worker
    );

    assert.equal(assignment.status, 200);

    assert.equal(
        await countWorkerInterests(job),
        0
    );

    const result = await rejectJob(job, worker);

    assert.equal(
        result.status,
        200,
        JSON.stringify(result.body)
    );

    await assertJobStatus(job, "Created");

    const savedJob = await getSavedJob(job);

    assert.ok(!savedJob.worker?.workerid);

    assert.equal(
        await countWorkerInterests(job),
        0
    );

    assert.equal(
        await countJobEvents(job, "JOB_REJECTED"),
        1
    );
});


// ============================================================================
// TEST 12 — PUBLIC JOB DISCOVERY AND PRIVACY
// ============================================================================

test("authenticated customer can see public Job previews", async () => {

    const customer = await createTestUser("customer");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "GET",

        path: "/api/v1/jobs/",

        actor: customer
    });

    assert.equal(result.status, 200);

    const returnedJob = result.body.data.find(
        item => String(item._id) === String(job._id)
    );

    assert.ok(returnedJob);

    assert.equal(
        returnedJob.title,
        job.title
    );

    assert.equal(
        returnedJob.address.city,
        "Hyderabad"
    );

    assert.equal(
        returnedJob.address.street,
        undefined
    );

    assert.equal(
        returnedJob.customer,
        undefined
    );

    assert.equal(
        returnedJob.worker,
        undefined
    );
});


test("unassigned worker receives a privacy-safe individual preview", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "GET",

        path: `/api/v1/jobs/${job._id}`,

        actor: worker
    });

    assert.equal(result.status, 200);

    const data = result.body.data;

    assert.equal(data.previewOnly, true);

    assert.equal(data.title, job.title);

    assert.equal(data.address.city, "Hyderabad");

    assert.equal(data.address.street, undefined);

    assert.equal(data.address.houseNo, undefined);

    assert.equal(data.address.landMark, undefined);

    assert.equal(data.customer, undefined);

    assert.equal(data.worker, undefined);
});


test("unrelated customer cannot view full Job details", async () => {

    const otherCustomer = await createTestUser("customer");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "GET",

        path: `/api/v1/jobs/${job._id}`,

        actor: otherCustomer
    });

    assert.equal(result.status, 403);
});


// ============================================================================
// TEST 13 — IDEMPOTENCY HEADER VALIDATION
// ============================================================================

test("missing idempotency key is rejected for interest submission", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: worker,

        body: {}
    });

    assert.equal(result.status, 400);

    assert.equal(
        await countWorkerInterests(job),
        0
    );
});


test("blank idempotency key is rejected", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: worker,

        idempotencyKey: "   ",

        body: {}
    });

    assert.equal(result.status, 400);

    assert.equal(
        await countWorkerInterests(job),
        0
    );
});


test("oversized idempotency key is rejected", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: worker,

        idempotencyKey: "K".repeat(256),

        body: {}
    });

    assert.equal(result.status, 400);
});


// ============================================================================
// TEST 14 — TRANSACTION ROLLBACK
// ============================================================================

test("interest and idempotency writes roll back when Outbox insertion fails", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const key = nextKey();

    const updatedAtBefore = (
        await Job.findById(job._id).lean()
    ).updatedAt;

    const restore = failOutboxEvent(
        "JOB_WORKER_INTERESTED"
    );

    let result;

    try {

        result = await expressInterest(
            job,
            worker,
            {
                key
            }
        );

    } finally {

        restore();
    }

    assert.equal(result.status, 500);

    assert.equal(
        await countWorkerInterests(job),
        0
    );

    assert.equal(
        await countJobEvents(job, "JOB_WORKER_INTERESTED"),
        0
    );

    assert.equal(
        await countIdempotencyRecords(worker, key),
        0
    );

    const savedJob = await getSavedJob(job);

    assert.equal(savedJob.status, "Created");

    assert.equal(
        new Date(savedJob.updatedAt).getTime(),
        new Date(updatedAtBefore).getTime()
    );
});


test("assignment and request updates roll back when Outbox insertion fails", async () => {

    const admin = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    await makeWorkerOnline(workerA);

    await makeWorkerOnline(workerB);

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    const key = nextKey();

    const restore = failOutboxEvent(
        "JOB_ASSIGNED"
    );

    let result;

    try {

        result = await assignWorker(
            job,
            admin,
            workerA,
            key
        );

    } finally {

        restore();
    }

    assert.equal(result.status, 500);

    await assertJobStatus(job, "Created");

    const requestA = await findInterest(job, workerA);

    const requestB = await findInterest(job, workerB);

    assert.equal(requestA.status, "Pending");

    assert.equal(requestB.status, "Pending");

    assert.equal(
        await countJobEvents(job, "JOB_ASSIGNED"),
        0
    );

    assert.equal(
        await countIdempotencyRecords(admin, key),
        0
    );
});


test("acceptance rolls back when Outbox insertion fails", async () => {

    const admin = await createTestUser("admin");

    const worker = await createTestUser("worker");

    await makeWorkerOnline(worker);

    const job = await createTestJob();

    await expressInterest(job, worker);

    await assignWorker(job, admin, worker);

    const restore = failOutboxEvent(
        "JOB_ACCEPTED"
    );

    let result;

    try {

        result = await acceptJob(job, worker);

    } finally {

        restore();
    }

    assert.equal(result.status, 500);

    await assertJobStatus(job, "Assigned");

    const request = await findInterest(job, worker);

    assert.equal(request.status, "Pending");

    assert.equal(
        await countJobEvents(job, "JOB_ACCEPTED"),
        0
    );
});


test("rejection rolls back when Outbox insertion fails", async () => {

    const admin = await createTestUser("admin");

    const workerA = await createTestUser("worker");

    const workerB = await createTestUser("worker");

    await makeWorkerOnline(workerA);

    await makeWorkerOnline(workerB);

    const job = await createTestJob();

    await expressInterest(job, workerA);

    await expressInterest(job, workerB);

    await assignWorker(job, admin, workerA);

    const restore = failOutboxEvent(
        "JOB_REJECTED"
    );

    let result;

    try {

        result = await rejectJob(job, workerA);

    } finally {

        restore();
    }

    assert.equal(result.status, 500);

    await assertJobStatus(job, "Assigned");

    const requestA = await findInterest(job, workerA);

    const requestB = await findInterest(job, workerB);

    assert.equal(requestA.status, "Pending");

    assert.equal(requestB.status, "Closed");

    assert.equal(
        await countJobEvents(job, "JOB_REJECTED"),
        0
    );
});


// ============================================================================
// TEST 15 — SAME TRANSACTION SESSION
// ============================================================================

test("business writes roll back if idempotency completion fails", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const key = nextKey();

    const originalFindOneAndUpdate =
        Idempotancy.findOneAndUpdate;

    Idempotancy.findOneAndUpdate = async function (
        filter,
        update,
        options
    ) {

        if (
            filter?.status === "IN_PROGRESS" &&
            options?.session
        ) {
            return null;
        }

        return originalFindOneAndUpdate.call(
            this,
            filter,
            update,
            options
        );
    };

    let result;

    try {

        result = await expressInterest(
            job,
            worker,
            {
                key
            }
        );

    } finally {

        Idempotancy.findOneAndUpdate =
            originalFindOneAndUpdate;
    }

    assert.equal(result.status, 500);

    assert.equal(
        await countWorkerInterests(job),
        0
    );

    assert.equal(
        await countJobEvents(job, "JOB_WORKER_INTERESTED"),
        0
    );

    assert.equal(
        await countIdempotencyRecords(worker, key),
        0
    );

    await assertJobStatus(job, "Created");
});


// ============================================================================
// TEST 16 — OUTBOX EVENT REGISTRATION
// ============================================================================

test("JOB_WORKER_INTERESTED is registered in Outbox event types", () => {

    assert.ok(
        OUTBOX_EVENT_TYPES.includes(
            "JOB_WORKER_INTERESTED"
        ),

        "JOB_WORKER_INTERESTED must be added to outbox-event.types.js"
    );
});


// ============================================================================
// TEST 17 — MALFORMED JSON
// ============================================================================

test("malformed JSON request returns HTTP 400", async () => {

    const worker = await createTestUser("worker");

    const job = await createTestJob();

    const result = await apiRequest({

        method: "POST",

        path: `/api/v1/jobs/${job._id}/interest`,

        actor: worker,

        idempotencyKey: nextKey(),

        rawBody: "{"
    });

    assert.equal(result.status, 400);

    assert.equal(
        await countWorkerInterests(job),
        0
    );
});


// ============================================================================
// TEST 18 — ADMIN INTEREST STATUS FILTERING
// ============================================================================

test(
    "administrator can filter job interests by all four statuses",
    async () => {

        const admin = await createTestUser("admin");

        const job = await createTestJob();

        const anotherJob = await createTestJob();

        const statuses = [
            "Pending",
            "Accepted",
            "Rejected",
            "Closed"
        ];

        const fixtures = [];

        // Create one worker for each request status.
        for (const status of statuses) {

            const worker = await createTestUser("worker");

            fixtures.push({
                worker,
                status
            });
        }

        // Create an unrelated request for another Job.
        const unrelatedWorker = await createTestUser("worker");

        const requestDocuments = fixtures.map(
            ({ worker, status }) => ({
                job: job._id,
                worker: worker._id,
                status,
                message: `Testing ${status}`
            })
        );

        requestDocuments.push({
            job: anotherJob._id,
            worker: unrelatedWorker._id,
            status: "Pending",
            message: "Unrelated job request"
        });

        await WorkerJobRequest.create(requestDocuments);

        // First verify that no-status filtering returns all four
        // requests belonging to this Job only.
        const allResult = await apiRequest({

            method: "GET",

            path: `/api/v1/jobs/${job._id}/interests`,

            actor: admin
        });

        assert.equal(
            allResult.status,
            200,
            JSON.stringify(allResult.body)
        );

        assert.equal(allResult.body.data.length, 4);

        assert.ok(
            allResult.body.data.every(
                request =>
                    String(request.job) === String(job._id)
            )
        );

        // Verify every individual status filter.
        for (const status of statuses) {

            const result = await apiRequest({

                method: "GET",

                path:
                    `/api/v1/jobs/${job._id}/interests?status=${status}`,

                actor: admin
            });

            assert.equal(
                result.status,
                200,
                JSON.stringify(result.body)
            );

            assert.equal(
                result.body.data.length,
                1,
                `Expected exactly one ${status} request`
            );

            const returnedRequest = result.body.data[0];

            assert.equal(
                returnedRequest.status,
                status
            );

            const expectedWorker = fixtures.find(
                item => item.status === status
            ).worker;

            assert.equal(
                String(returnedRequest.worker._id),
                String(expectedWorker._id)
            );

            // Verify populated worker projection.
            assert.ok(returnedRequest.worker.name);

            assert.ok(returnedRequest.worker.mobileNumber);

            assert.equal(
                returnedRequest.worker.email,
                undefined,
                "Worker email must not be exposed"
            );

            // Verify the requested Job.
            assert.equal(
                String(returnedRequest.job),
                String(job._id)
            );
        }
    }
);


// ============================================================================
// TEST 19 — INVALID STATUS FILTER
// ============================================================================

test(
    "administrator cannot filter interests using an invalid status",
    async () => {

        const admin = await createTestUser("admin");

        const worker = await createTestUser("worker");

        const job = await createTestJob();

        await WorkerJobRequest.create({

            job: job._id,

            worker: worker._id,

            status: "Pending",

            message: "Valid request"
        });

        const result = await apiRequest({

            method: "GET",

            path:
                `/api/v1/jobs/${job._id}/interests?status=Processing`,

            actor: admin
        });

        assert.equal(
            result.status,
            400,
            JSON.stringify(result.body)
        );
    }
);


// ============================================================================
// TEST 20 — ADMIN INTEREST PAGINATION
// ============================================================================

test(
    "administrator interest listing paginates 25 requests correctly",
    async () => {

        const admin = await createTestUser("admin");

        const job = await createTestJob();

        // Create 25 distinct workers.
        const workers = [];

        for (let i = 0; i < 25; i++) {

            const worker = await createTestUser("worker");

            workers.push(worker);
        }

        // Create 25 Pending requests for the same Job.
        const requestDocuments = workers.map(
            worker => ({

                job: job._id,

                worker: worker._id,

                status: "Pending",

                message: "Pagination test"
            })
        );

        await WorkerJobRequest.create(requestDocuments);

        // Request page 0.
        const firstPage = await apiRequest({

            method: "GET",

            path:
                `/api/v1/jobs/${job._id}/interests?status=Pending&page=0`,

            actor: admin
        });

        assert.equal(
            firstPage.status,
            200,
            JSON.stringify(firstPage.body)
        );

        assert.equal(
            firstPage.body.data.length,
            20,
            "First page must contain 20 requests"
        );

        // Request page 1.
        const secondPage = await apiRequest({

            method: "GET",

            path:
                `/api/v1/jobs/${job._id}/interests?status=Pending&page=1`,

            actor: admin
        });

        assert.equal(
            secondPage.status,
            200,
            JSON.stringify(secondPage.body)
        );

        assert.equal(
            secondPage.body.data.length,
            5,
            "Second page must contain the remaining 5 requests"
        );

        // Extract IDs from both pages.
        const firstPageIds = firstPage.body.data.map(
            request => String(request._id)
        );

        const secondPageIds = secondPage.body.data.map(
            request => String(request._id)
        );

        // No duplicate records across pages.
        const combinedIds = [
            ...firstPageIds,
            ...secondPageIds
        ];

        assert.equal(
            new Set(combinedIds).size,
            25,
            "Pagination must not return duplicate requests"
        );

        // Compare with the actual expected database ordering.
        const expectedRequests = await WorkerJobRequest.find({

            job: job._id,

            status: "Pending"

        })
            .sort({
                createdAt: 1,
                _id: 1
            })
            .select("_id")
            .lean();

        const expectedIds = expectedRequests.map(
            request => String(request._id)
        );

        assert.deepEqual(
            combinedIds,
            expectedIds,
            "Both pages must preserve the expected database ordering"
        );
    }
);


// ============================================================================
// TEST 21 — PAGINATION DEFAULTS
// ============================================================================

test(
    "negative administrator interest page safely defaults to page zero",
    async () => {

        const admin = await createTestUser("admin");

        const job = await createTestJob();

        const workers = [];

        for (let i = 0; i < 3; i++) {

            workers.push(
                await createTestUser("worker")
            );
        }

        await WorkerJobRequest.create(
            workers.map(worker => ({

                job: job._id,

                worker: worker._id,

                status: "Pending"
            }))
        );

        const defaultPage = await apiRequest({

            method: "GET",

            path: `/api/v1/jobs/${job._id}/interests?page=0`,

            actor: admin
        });

        const negativePage = await apiRequest({

            method: "GET",

            path: `/api/v1/jobs/${job._id}/interests?page=-5`,

            actor: admin
        });

        assert.equal(defaultPage.status, 200);

        assert.equal(negativePage.status, 200);

        assert.deepEqual(
            negativePage.body.data.map(item => String(item._id)),
            defaultPage.body.data.map(item => String(item._id))
        );
    }
);


// ============================================================================
// TEST 22 — OPERATOR AUTHORIZATION: INTEREST REVIEW
// ============================================================================

test(
    "operator can view interested workers",
    async () => {

        const operator = await createTestUser("operator");

        const worker = await createTestUser("worker");

        const job = await createTestJob();

        await expressInterest(job, worker);

        const result = await apiRequest({

            method: "GET",

            path: `/api/v1/jobs/${job._id}/interests`,

            actor: operator
        });

        assert.equal(
            result.status,
            200,
            JSON.stringify(result.body)
        );

        assert.equal(result.body.data.length, 1);

        assert.equal(
            String(result.body.data[0].worker._id),
            String(worker._id)
        );

        assert.equal(
            result.body.data[0].status,
            "Pending"
        );
    }
);

// ============================================================================
// TEST 23 — OPERATOR AUTHORIZATION: JOB ASSIGNMENT
// ============================================================================

test(
    "operator can assign an online worker to a Job",
    async () => {

        const operator = await createTestUser("operator");

        const worker = await createTestUser("worker");

        await makeWorkerOnline(worker);

        const job = await createTestJob();

        await expressInterest(job, worker);

        const result = await assignWorker(
            job,
            operator,
            worker
        );

        assert.equal(
            result.status,
            200,
            JSON.stringify(result.body)
        );

        const savedJob = await getSavedJob(job);

        assert.equal(savedJob.status, "Assigned");

        assert.equal(
            String(savedJob.worker.workerid),
            String(worker._id)
        );

        assert.equal(
            await countJobEvents(job, "JOB_ASSIGNED"),
            1
        );
    }
);
