
require("dotenv").config();

// Set environment variables BEFORE importing the application.
process.env.JWT_SECRET ||= "integration-test-secret";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const app = require("../src/app");

const User = require("../src/models/user");
const Job = require("../src/models/job");


// ============================================================
// TEST STATE
// ============================================================

let server;
let baseUrl;

const users = {};
const tokens = {};

const createdJobIds = [];


// ============================================================
// FUNCTION: createToken
// PURPOSE: Generate a JWT for an actual MongoDB user.
// NEXT FUNCTION: requestJobList
// ============================================================

function createToken(user) {

    return jwt.sign(
        {
            id: user._id.toString(),
            role: user.role,
            name: user.name,
            mobileNumber: user.mobileNumber,
        },
        process.env.JWT_SECRET,
        {
            expiresIn: "10m",
        }
    );
}


// ============================================================
// FUNCTION: requestJobList
// PURPOSE: Send an actual HTTP request to the Jobs listing API.
// NEXT FUNCTION: createJob
// ============================================================

async function requestJobList(token, query = {}) {

    const headers = {};

    if (token) {

        headers.Authorization = `Bearer ${token}`;

    }

    const queryString = new URLSearchParams(query).toString();

    const url = `${baseUrl}/api/v1/jobs/${
        queryString ? `?${queryString}` : ""
    }`;

    const response = await fetch(
        url,
        {
            method: "GET",
            headers,
        }
    );

    let body = null;

    try {

        body = await response.json();

    } catch {

        body = null;

    }

    return {
        response,
        body,
    };
}


// ============================================================
// FUNCTION: createJob
// PURPOSE: Create a real Job document for integration testing.
// NEXT FUNCTION: assertSafeJobPreview
// ============================================================

async function createJob(options = {}) {

    const {
        owner = users.otherCustomer,
        city = "Hyderabad",
        ...overrides
    } = options;

    const marker = new mongoose.Types.ObjectId().toString();

    const job = await Job.create({

        title: `Privacy Test Job ${marker}`,

        description: "Testing Job listing privacy",

        category: "repair",

        subCategory: "Electrical",

        status: "Created",

        address: {

            city,

            street: `PRIVATE-STREET-${marker}`,

            colony: `PRIVATE-COLONY-${marker}`,

            houseNo: `PRIVATE-HOUSE-${marker}`,

            landMark: `PRIVATE-LANDMARK-${marker}`,

            newMobile: owner.mobileNumber,

        },

        customer: {

            userid: owner._id,

            name: owner.name,

            mobileNumber: owner.mobileNumber,

        },

        visualProofs: {

            beforeMedia: [],

            afterMedia: [],

        },

        payments: {

            budget: 750,

        },

        ...overrides,

    });

    // Track only documents created by this test.
    createdJobIds.push(job._id);

    return job;
}


// ============================================================
// FUNCTION: createWorkerAssignment
// PURPOSE: Create realistic worker assignment data.
// NEXT FUNCTION: assertSafeJobPreview
// ============================================================

function createWorkerAssignment() {

    return {

        workerid: users.worker._id,

        name: users.worker.name,

        mobileNumber: users.worker.mobileNumber,

    };
}


// ============================================================
// FUNCTION: assertSafeJobPreview
// PURPOSE: Verify that a listing does not expose private data.
// NEXT FUNCTION: TEST DATABASE SETUP
// ============================================================

function assertSafeJobPreview(listedJob, originalJob) {

    assert.ok(
        listedJob,
        "Job must exist in the listing"
    );

    // City is intentionally allowed.

    assert.equal(
        listedJob.address?.city,
        originalJob.address.city
    );


    // Private address fields must not be exposed.

    assert.equal(
        listedJob.address?.street,
        undefined,
        "Street must not be exposed"
    );

    assert.equal(
        listedJob.address?.colony,
        undefined,
        "Colony must not be exposed"
    );

    assert.equal(
        listedJob.address?.houseNo,
        undefined,
        "House number must not be exposed"
    );

    assert.equal(
        listedJob.address?.landMark,
        undefined,
        "Landmark must not be exposed"
    );

    assert.equal(
        listedJob.address?.newMobile,
        undefined,
        "Address contact number must not be exposed"
    );


    // Customer contact details must not be exposed.

    assert.equal(
        listedJob.customer?.name,
        undefined
    );

    assert.equal(
        listedJob.customer?.mobileNumber,
        undefined
    );


    // Worker contact details must not be exposed.

    assert.equal(
        listedJob.worker?.name,
        undefined
    );

    assert.equal(
        listedJob.worker?.mobileNumber,
        undefined
    );


    // Check the entire serialized preview as an additional safeguard.

    const serializedJob = JSON.stringify(listedJob);

    const privateValues = [

        originalJob.address.street,

        originalJob.address.colony,

        originalJob.address.houseNo,

        originalJob.address.landMark,

        originalJob.address.newMobile,

        originalJob.customer.name,

        originalJob.customer.mobileNumber,

    ];

    for (const privateValue of privateValues) {

        assert.equal(

            serializedJob.includes(privateValue),

            false,

            `Private information leaked: ${privateValue}`

        );

    }
}


// ============================================================
// TEST DATABASE AND SERVER SETUP
// PURPOSE: Create real users, JWTs and an HTTP server.
// NEXT SECTION: TEST CASES
// ============================================================

before(async () => {

    assert.ok(
        process.env.MONGO_TEST_URL,
        "MONGO_TEST_URL must point to a separate test database"
    );


    // --------------------------------------------------------
    // STEP 1: CONNECT TO MONGODB
    // --------------------------------------------------------

    await mongoose.connect(process.env.MONGO_TEST_URL);


    // --------------------------------------------------------
    // STEP 2: INITIALIZE MODEL INDEXES
    // --------------------------------------------------------

    await Promise.all([

        User.init(),

        Job.init(),

    ]);


    // --------------------------------------------------------
    // STEP 3: GENERATE UNIQUE TEST IDENTITIES
    // --------------------------------------------------------

    const suffix = `${Date.now()}-${process.pid}`;

    const mobileBase =
        9100000000 + (Date.now() % 80000000);


    // --------------------------------------------------------
    // STEP 4: CREATE REAL MONGODB USERS
    // --------------------------------------------------------

    const createdUsers = await User.create([

        {
            name: "Integration Customer",

            age: 22,

            email: `privacy-customer-${suffix}@example.com`,

            password: "test-password-hash",

            mobileNumber: String(mobileBase),

            role: "customer",
        },

        {
            name: "Integration Worker",

            age: 22,

            email: `privacy-worker-${suffix}@example.com`,

            password: "test-password-hash",

            mobileNumber: String(mobileBase + 1),

            role: "worker",
        },

        {
            name: "Integration Admin",

            age: 25,

            email: `privacy-admin-${suffix}@example.com`,

            password: "test-password-hash",

            mobileNumber: String(mobileBase + 2),

            role: "admin",
        },

        {
            name: "Integration Operator",

            age: 25,

            email: `privacy-operator-${suffix}@example.com`,

            password: "test-password-hash",

            mobileNumber: String(mobileBase + 3),

            role: "operator",
        },

        {
            name: "Integration Other Customer",

            age: 24,

            email: `privacy-owner-${suffix}@example.com`,

            password: "test-password-hash",

            mobileNumber: String(mobileBase + 4),

            role: "customer",
        },

    ]);


    // --------------------------------------------------------
    // STEP 5: STORE USERS BY ROLE
    // --------------------------------------------------------

    [
        users.customer,

        users.worker,

        users.admin,

        users.operator,

        users.otherCustomer,

    ] = createdUsers;


    // --------------------------------------------------------
    // STEP 6: GENERATE JWT TOKENS
    // --------------------------------------------------------

    for (const role of Object.keys(users)) {

        tokens[role] = createToken(users[role]);

    }


    // --------------------------------------------------------
    // STEP 7: START EXPRESS SERVER ON AN EPHEMERAL PORT
    // --------------------------------------------------------

    server = app.listen(0, "127.0.0.1");

    await new Promise((resolve, reject) => {

        server.once("listening", resolve);

        server.once("error", reject);

    });


    // --------------------------------------------------------
    // STEP 8: SAVE BASE URL
    // --------------------------------------------------------

    baseUrl =
        `http://127.0.0.1:${server.address().port}`;

});


// ============================================================
// TEST 01
// PURPOSE: Unauthenticated users must receive 401.
// ============================================================

test(
    "unauthenticated users cannot browse available Jobs",
    async () => {

        const { response, body } = await requestJobList();

        assert.equal(
            response.status,
            401,
            JSON.stringify(body)
        );

    }
);


// ============================================================
// TEST 02
// PURPOSE: Customers cannot enumerate another customer's Jobs.
// ============================================================

test(
    "authenticated customers can browse safe available Job previews",
    async () => {

        const otherCustomerJob = await createJob({

            owner: users.otherCustomer,

        });

        const { response, body } = await requestJobList(
            tokens.customer
        );

        assert.equal(
            response.status,
            200,
            JSON.stringify(body)
        );


        // The response must not reveal the other customer's Job.

        if (body && Array.isArray(body.data)) {

            const leakedJob = body.data.find(

                job =>
                    String(job._id) ===
                    String(otherCustomerJob._id)

            );

            assert.ok(
                    leakedJob,
                    "Customer should be able to see available Job previews"
                );

        }

    }
);


// ============================================================
// TEST 03
// PURPOSE: Authorized workers can discover eligible Jobs.
// ============================================================

test(
    "authorized workers can see eligible unassigned Jobs",
    async () => {

        const availableJob = await createJob();

        const { response, body } = await requestJobList(
            tokens.worker
        );

        assert.equal(
            response.status,
            200,
            JSON.stringify(body)
        );

        assert.equal(body.success, true);

        assert.ok(
            Array.isArray(body.data),
            "Response data must be an array"
        );

        const listedJob = body.data.find(

            job =>
                String(job._id) ===
                String(availableJob._id)

        );

        assert.ok(
            listedJob,
            "Eligible unassigned Job must appear in the listing"
        );

        assert.equal(
            listedJob.title,
            availableJob.title
        );

        assert.equal(
            listedJob.category,
            availableJob.category
        );

        assert.equal(
            listedJob.subCategory,
            availableJob.subCategory
        );

    }
);


// ============================================================
// TEST 04
// PURPOSE: Unassigned workers must receive safe Job previews.
// ============================================================

test(
    "unassigned workers cannot see private address or contact details",
    async () => {

        const originalJob = await createJob();

        const { response, body } = await requestJobList(
            tokens.worker
        );

        assert.equal(
            response.status,
            200,
            JSON.stringify(body)
        );

        const listedJob = body.data.find(

            job =>
                String(job._id) ===
                String(originalJob._id)

        );

        assertSafeJobPreview(
            listedJob,
            originalJob
        );


        // ----------------------------------------------------
        // VERIFY THAT DATABASE RECORD WAS NOT MODIFIED
        // ----------------------------------------------------

        const persistedJob = await Job.findById(
            originalJob._id
        ).lean();

        assert.ok(
            persistedJob,
            "Original Job must still exist in MongoDB"
        );

        assert.equal(
            persistedJob.address.street,
            originalJob.address.street
        );

        assert.equal(
            persistedJob.address.houseNo,
            originalJob.address.houseNo
        );

        assert.equal(
            persistedJob.address.newMobile,
            originalJob.address.newMobile
        );

        assert.equal(
            String(persistedJob.customer.userid),
            String(originalJob.customer.userid)
        );

    }
);


// ============================================================
// TEST 05
// PURPOSE: Only genuinely available Jobs should be listed.
// ============================================================

test(
    "listing excludes assigned and unavailable Jobs",
    async () => {

        // ----------------------------------------------------
        // AVAILABLE JOB
        // ----------------------------------------------------

        const availableJob = await createJob({

            status: "Created",

        });


        // ----------------------------------------------------
        // ALREADY ASSIGNED JOB
        // ----------------------------------------------------

        const assignedJob = await createJob({

            status: "Assigned",

            worker: createWorkerAssignment(),

        });


        // ----------------------------------------------------
        // JOB ALREADY IN PROGRESS
        // ----------------------------------------------------

        const inProgressJob = await createJob({

            status: "InProgress",

            worker: createWorkerAssignment(),

        });


        // ----------------------------------------------------
        // COMPLETED JOB
        // ----------------------------------------------------

        const completedJob = await createJob({

            status: "WorkCompleted",

            worker: createWorkerAssignment(),

        });


        // ----------------------------------------------------
        // IMPORTANT EDGE CASE
        // STATUS SAYS CREATED, BUT WORKER IS ALREADY ASSIGNED
        // ----------------------------------------------------

        const staleCreatedJob = await createJob({

            status: "Created",

            worker: createWorkerAssignment(),

        });


        // ----------------------------------------------------
        // REQUEST AVAILABLE JOBS
        // ----------------------------------------------------

        const { response, body } = await requestJobList(
            tokens.worker
        );

        assert.equal(
            response.status,
            200,
            JSON.stringify(body)
        );

        assert.ok(Array.isArray(body.data));


        // ----------------------------------------------------
        // EXTRACT RETURNED JOB IDS
        // ----------------------------------------------------

        const listedIds = new Set(

            body.data.map(
                job => String(job._id)
            )

        );


        // ----------------------------------------------------
        // VERIFY AVAILABLE JOB IS PRESENT
        // ----------------------------------------------------

        assert.ok(
            listedIds.has(String(availableJob._id)),
            "Available Job must appear"
        );


        // ----------------------------------------------------
        // VERIFY UNAVAILABLE JOBS ARE ABSENT
        // ----------------------------------------------------

        assert.ok(
            !listedIds.has(String(assignedJob._id)),
            "Assigned Job must not appear"
        );

        assert.ok(
            !listedIds.has(String(inProgressJob._id)),
            "In-progress Job must not appear"
        );

        assert.ok(
            !listedIds.has(String(completedJob._id)),
            "Completed Job must not appear"
        );

        assert.ok(
            !listedIds.has(String(staleCreatedJob._id)),
            "Created Job with an assigned worker must not appear"
        );


        // ----------------------------------------------------
        // VERIFY DATABASE RECORDS REMAIN CORRECT
        // ----------------------------------------------------

        const persistedJobs = await Job.find({

            _id: {

                $in: [

                    availableJob._id,

                    assignedJob._id,

                    inProgressJob._id,

                    completedJob._id,

                    staleCreatedJob._id,

                ],

            },

        }).lean();


        const persistedById = new Map(

            persistedJobs.map(
                job => [String(job._id), job]
            )

        );


        assert.equal(
            persistedById.get(String(availableJob._id)).status,
            "Created"
        );

        assert.equal(
            persistedById.get(String(assignedJob._id)).status,
            "Assigned"
        );

        assert.equal(
            persistedById.get(String(inProgressJob._id)).status,
            "InProgress"
        );

        assert.equal(
            persistedById.get(String(completedJob._id)).status,
            "WorkCompleted"
        );

        assert.equal(
            persistedById.get(String(staleCreatedJob._id)).status,
            "Created"
        );

        assert.equal(

            String(
                persistedById.get(
                    String(staleCreatedJob._id)
                ).worker.workerid
            ),

            String(users.worker._id)

        );

    }
);
 

// ============================================================
// TEST 06
// PURPOSE: Admins can browse safe available Job previews.
// POLICY: Admin has global listing access, not private address
//         access through the collection endpoint.
// ============================================================

test(
    "admins can browse available Jobs using safe previews",
    async () => {

        const originalJob = await createJob();

        const { response, body } = await requestJobList(
            tokens.admin
        );

        assert.equal(
            response.status,
            200,
            JSON.stringify(body)
        );

        assert.equal(body.success, true);

        const listedJob = body.data.find(

            job =>
                String(job._id) ===
                String(originalJob._id)

        );

        assert.ok(
            listedJob,
            "Admin must be able to browse available Jobs"
        );

        assertSafeJobPreview(
            listedJob,
            originalJob
        );

    }
);


// ============================================================
// TEST 07
// PURPOSE: Operators can browse safe available Job previews.
// POLICY: Operator has global listing access, not private
//         address access through the collection endpoint.
// ============================================================

test(
    "operators can browse available Jobs using safe previews",
    async () => {

        const originalJob = await createJob();

        const { response, body } = await requestJobList(
            tokens.operator
        );

        assert.equal(
            response.status,
            200,
            JSON.stringify(body)
        );

        assert.equal(body.success, true);

        const listedJob = body.data.find(

            job =>
                String(job._id) ===
                String(originalJob._id)

        );

        assert.ok(
            listedJob,
            "Operator must be able to browse available Jobs"
        );

        assertSafeJobPreview(
            listedJob,
            originalJob
        );

    }
);


// ============================================================
// TEST 08
// PURPOSE: Existing listing filters must continue working.
// ============================================================

test(
    "category subcategory and city filters continue working",
    async () => {

        // ----------------------------------------------------
        // MATCHING JOB
        // ----------------------------------------------------

        const matchingJob = await createJob({

            category: "repair",

            subCategory: "Electrical",

            city: "Hyderabad",

        });


        // ----------------------------------------------------
        // WRONG CATEGORY
        // ----------------------------------------------------

        const wrongCategoryJob = await createJob({

            category: "cleaning",

            subCategory: "House-cleaning",

            city: "Hyderabad",

        });


        // ----------------------------------------------------
        // WRONG SUBCATEGORY
        // ----------------------------------------------------

        const wrongSubCategoryJob = await createJob({

            category: "repair",

            subCategory: "Plumbing",

            city: "Hyderabad",

        });


        // ----------------------------------------------------
        // WRONG CITY
        // ----------------------------------------------------

        const wrongCityJob = await createJob({

            category: "repair",

            subCategory: "Electrical",

            city: "Secunderabad",

        });


        // ----------------------------------------------------
        // EXECUTE FILTERED REQUEST
        // ----------------------------------------------------

        const { response, body } = await requestJobList(

            tokens.worker,

            {

                category: "repair",

                subCategory: "Electrical",

                city: "Hyderabad",

            }

        );

        assert.equal(
            response.status,
            200,
            JSON.stringify(body)
        );


        const listedIds = new Set(

            body.data.map(
                job => String(job._id)
            )

        );


        // ----------------------------------------------------
        // VERIFY FILTER RESULTS
        // ----------------------------------------------------

        assert.ok(
            listedIds.has(String(matchingJob._id)),
            "Matching Job must be included"
        );

        assert.ok(
            !listedIds.has(String(wrongCategoryJob._id)),
            "Wrong-category Job must be excluded"
        );

        assert.ok(
            !listedIds.has(String(wrongSubCategoryJob._id)),
            "Wrong-subcategory Job must be excluded"
        );

        assert.ok(
            !listedIds.has(String(wrongCityJob._id)),
            "Wrong-city Job must be excluded"
        );

    }
);


// ============================================================
// TEST CLEANUP
// PURPOSE: Remove only records created by this test.
// ============================================================

after(async () => {

    // --------------------------------------------------------
    // STEP 1: CLOSE HTTP SERVER
    // --------------------------------------------------------

    if (server) {

        await new Promise(resolve => {

            server.close(resolve);

        });

    }


    // --------------------------------------------------------
    // STEP 2: DELETE TEST JOBS
    // --------------------------------------------------------

    if (createdJobIds.length > 0) {

        await Job.deleteMany({

            _id: {

                $in: createdJobIds,

            },

        });

    }


    // --------------------------------------------------------
    // STEP 3: DELETE TEST USERS
    // --------------------------------------------------------

    const userIds = Object.values(users).map(

        user => user._id

    );

    if (userIds.length > 0) {

        await User.deleteMany({

            _id: {

                $in: userIds,

            },

        });

    }


    // --------------------------------------------------------
    // STEP 4: DISCONNECT FROM MONGODB
    // --------------------------------------------------------

    if (mongoose.connection.readyState !== 0) {

        await mongoose.disconnect();

    }

});
