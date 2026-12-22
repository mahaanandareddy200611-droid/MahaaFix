require("dotenv").config();

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const JobService = require("../src/Modules/Job/Job.Services");

const User = require("../src/models/user");
const Job = require("../src/models/job");
const OutBox = require("../src/models/OutBox");

let customer;
let createdUsers = [];

let counter = 0;

const mobileNumberSeed =
    9000000000 +
    (Date.now() % 100000) * 1000 +
    (process.pid % 1000);

async function createTestUser(role) {

    counter++;

    const suffix = `${Date.now()}-${process.pid}-${counter}`;

    const user = await User.create({
        name: `Test ${role}`,
        age: 22,
        email: `test-${role}-${suffix}@example.com`,
        password: "test-password-hash",
        mobileNumber: String(mobileNumberSeed + counter),
        role
    });

    createdUsers.push(user);

    return user;
}

async function createTestJob({
    status,
    worker = null
}) {

    return Job.create({

        title: "Authorization test Job",

        description: "Testing authorization boundary",

        category: "repair",

        subCategory: "Electrical",

        status,

        address: {
            city: "Hyderabad",
            street: "Test Street",
            houseNo: "101",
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
            budget: 500
        }
    });
}

before(async () => {

    assert.ok(
        process.env.MONGO_TEST_URL,
        "MONGO_TEST_URL is required"
    );

    await mongoose.connect(process.env.MONGO_TEST_URL);

    const hello = await mongoose.connection.db
        .admin()
        .command({ hello: 1 });

    assert.ok(
        hello.setName || hello.msg === "isdbgrid",
        "MongoDB transactions require a replica set or sharded cluster"
    );

    await Promise.all([
        User.init(),
        Job.init(),
        OutBox.init()
    ]);

    customer = await createTestUser("customer");
});


after(async () => {

    try {

        if (mongoose.connection.readyState === 1) {

            if (customer?._id) {

                const jobs = await Job.find({
                    "customer.userid": customer._id
                })
                    .select("_id")
                    .lean();

                const jobIds = jobs.map(job => String(job._id));

                await Promise.all([

                    OutBox.deleteMany({
                        aggregateType: "Job",
                        aggregateId: { $in: jobIds }
                    }),

                    Job.deleteMany({
                        "customer.userid": customer._id
                    })

                ]);
            }

            if (createdUsers.length > 0) {

                await User.deleteMany({
                    _id: {
                        $in: createdUsers.map(user => user._id)
                    }
                });

            }
        }

    } finally {

        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }

    }
});

test("different customer cannot update another customer's Job", async () => {

    const customerB = await createTestUser("customer");

    const job = await createTestJob({
        status: "WaitingCustomerApproval"
    });

    await assert.rejects(

        JobService.updateStatus(
            job,
            customerB,
            "InProgress"
        ),

        error => error.statusCode === 409
    );

    const savedJob = await Job.findById(job._id);

    assert.equal(
        savedJob.status,
        "WaitingCustomerApproval"
    );

    const events = await OutBox.countDocuments({
        aggregateType: "Job",
        aggregateId: String(job._id),
        eventType: "JOB_STATUS_UPDATED"
    });

    assert.equal(events, 0);
});

test("unassigned worker cannot complete another worker's Job", async () => {

    const assignedWorker = await createTestUser("worker");

    const otherWorker = await createTestUser("worker");

    const job = await createTestJob({
        status: "InProgress",
        worker: assignedWorker
    });

    const afterMedia = [
        new mongoose.Types.ObjectId()
    ];

    await assert.rejects(

        JobService.WorkCompleted(
            job,
            otherWorker,
            afterMedia
        ),

        error => error.statusCode === 409
    );

    const savedJob = await Job.findById(job._id);

    assert.equal(
        savedJob.status,
        "InProgress"
    );

    const events = await OutBox.countDocuments({
        aggregateType: "Job",
        aggregateId: String(job._id),
        eventType: "JOB_WORK_COMPLETED"
    });

    assert.equal(events, 0);
});




test("admin and operator can complete Jobs without worker assignment", async () => {

    const assignedWorker = await createTestUser("worker");

    for (const role of ["admin", "operator"]) {

        const privilegedUser = await createTestUser(role);

        const job = await createTestJob({
            status: "InProgress",
            worker: assignedWorker
        });

        const afterMedia = [
            new mongoose.Types.ObjectId()
        ];

        const updatedJob = await JobService.WorkCompleted(
            job,
            privilegedUser,
            afterMedia
        );

        assert.equal(
            updatedJob.status,
            "WorkCompleted"
        );

        const savedJob = await Job.findById(job._id);

        assert.equal(
            savedJob.status,
            "WorkCompleted"
        );

        const events = await OutBox.countDocuments({
            aggregateType: "Job",
            aggregateId: String(job._id),
            eventType: "JOB_WORK_COMPLETED"
        });

        assert.equal(events, 1);
    }
});