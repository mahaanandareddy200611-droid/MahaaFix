// ============================================================================
// JOB SERVICE
// ----------------------------------------------------------------------------
// Responsibilities:
//   - Create and retrieve Jobs
//   - Assign and accept Jobs
//   - Enforce workflow and actor policies
//   - Perform atomic Job mutations
//   - Write Outbox events in the same transaction as each mutation
//
// Authorization design:
//   1. Route middleware checks whether the request can access the loaded Job.
//   2. Service methods enforce the role allowed to perform the operation.
//   3. Database filters re-check ownership/assignment and expected status at
//      the exact moment of the write. This protects against stale requests.
// ============================================================================

const mongoose = require("mongoose");
const Job = require("../../models/job");
const AppError = require("../../utils/AppError");
const User = require("../../models/user");
const workflow = require("../../utils/workflow");

const {
    withTransaction,
} = require("../../infrastructure/transactions/transaction");

const outboxEvent = require("../../infrastructure/outbox/outbox.service");
const Media = require("../../models/Media");

const {
    WORKER_HEARTBEAT_TTL_MS,
} = require("../../config/presence");

const WorkerJobRequest = require("../../models/WorkerJobRequest")


// ============================================================================
// FUNCTION: createJobs
// PURPOSE: Create a Job and its JOB_CREATED Outbox event atomically.
// NEXT FUNCTION: myJobs
// ============================================================================

exports.createJobs = async (data, user, session) => {

    // An active transaction is required.
    if (!session || !session.inTransaction()) {
        throw new Error("Active transaction required");
    }

    if (!user || user.role !== "customer") {
        throw new AppError("Only customers can create jobs", 403);
    }

    const {
        beforeMedia,
        budget,
        paymentStatus,
        ...jobData
    } = data;

    if (!Array.isArray(beforeMedia)) {
        throw new AppError("Before-media must be an array", 400);
    }

    // Remove duplicate media IDs.
    const normalizedBeforeMedia = [
        ...new Set(beforeMedia.map(String)),
    ];

    // Validate uploaded images.
    if (normalizedBeforeMedia.length > 0) {

        const uploadedMedia = await Media.find({
            _id: {
                $in: normalizedBeforeMedia,
            },

            uploadedBy: user.id,
            type: "image",
            status: "completed",

        })
            .select("_id")
            .session(session);

        if (uploadedMedia.length !== normalizedBeforeMedia.length) {
            throw new AppError(
                "Every attached photo must be a completed image uploaded by you",
                400
            );
        }
    }

    // Create the Job.
    const [newJob] = await Job.create(
        [
            {
                ...jobData,

                status: "Created",

                customer: {
                    userid: user.id,
                    name: user.name,
                    mobileNumber: user.mobileNumber,
                },

                visualProofs: {
                    beforeMedia: normalizedBeforeMedia,
                },

                payments: {
                    budget,
                    paymentStatus: paymentStatus || "Pending",
                },
            },
        ],
        {
            session,
        }
    );

    // Write Outbox event in the same transaction.
    await outboxEvent({
        session,

        eventType: "JOB_CREATED",

        aggregateType: "Job",

        aggregateId: newJob._id,

        payload: {
            jobId: newJob._id.toString(),

            customerId: user.id.toString(),

            category: newJob.category,

            city: newJob.address?.city,

            address: newJob.address,
        },
    });

    // Job.create() already persists the document.
    return newJob;
};


// ============================================================================
// FUNCTION: myJobs
// PURPOSE: Return Jobs visible to the current user.
// NEXT FUNCTION: getJobs
// ============================================================================

exports.myJobs = async (user, query = {}) => {

    if (!user || !user.id) {
        throw new AppError("Unauthorized", 401);
    }

    const allowedRoles = [
        "customer",
        "worker",
        "admin",
        "operator",
    ];

    const role = String(user.role || "").toLowerCase();

    if (!allowedRoles.includes(role)) {
        throw new AppError("Access denied", 403);
    }

    // Pagination.
    const requestedPage = Number.parseInt(query.page, 10);

    const page =
        Number.isInteger(requestedPage) && requestedPage >= 0
            ? requestedPage
            : 0;

    const limit = 20;

    const filter = {};

    // Customers and workers can see only their own Jobs.
    if (role === "worker") {

        filter["worker.workerid"] = user.id;

    } else if (role === "customer") {

        filter["customer.userid"] = user.id;
    }

    // Admins and operators can inspect Jobs across accounts.
    if (query.category) {
        filter.category = query.category;
    }

    if (query.subCategory) {
        filter.subCategory = query.subCategory;
    }

    // Validate status filter.
    if (query.status) {

        const allowedStatuses = [
            "Created",
            "Assigned",
            "WorkerAccepted",
            "Checking",
            "WaitingCustomerApproval",
            "TemporaryFixApproved",
            "InProgress",
            "WorkCompleted",
            "Verified",
            "ReworkRequired",
            "Reject",
        ];

        if (!allowedStatuses.includes(query.status)) {
            throw new AppError("Invalid job status filter", 400);
        }

        filter.status = query.status;
    }

    // City search.
    if (query.city) {

        const escapedCity = String(query.city)
            .trim()
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        if (escapedCity) {

            filter["address.city"] = {
                $regex: escapedCity,
                $options: "i",
            };
        }
    }

    return Job.find(filter)
        .select(
            "title description category subCategory status address.city address.street customer.userid customer.name worker.workerid worker.name worker.mobileNumber payments.budget createdAt updatedAt"
        )
        .sort({
            createdAt: -1,
            _id: -1,
        })
        .skip(page * limit)
        .limit(limit)
        .lean();
};


// ============================================================================
// FUNCTION: getJobs
// PURPOSE: Return available Jobs waiting to be assigned.
// NEXT FUNCTION: getThisJob
// ============================================================================


exports.getJobs = async (query = {}) => {

    // 1. Safe pagination.
    const requestedPage = Number.parseInt(query.page, 10);

    const page =
        Number.isInteger(requestedPage) && requestedPage >= 0
            ? requestedPage
            : 0;

    const limit = 20;

    // 2. Only available Jobs.
    const filter = {
        status: "Created",
        "worker.workerid": null
    };

    // 3. Optional filters.
    if (query.category) {
        filter.category = query.category;
    }

    if (query.subCategory) {
        filter.subCategory = query.subCategory;
    }

    if (query.city) {
        filter["address.city"] = query.city;
    }

    // 4. Fetch newest Jobs first.
    return Job.find(filter)

        // Never expose private address information here.
        .select(
            "title category subCategory status address.city payments.budget createdAt"
        )

        .sort({
            createdAt: -1,
            _id: -1
        })

        .skip(page * limit)

        .limit(limit)

        .lean();
};


// ============================================================================
// FUNCTION: getThisJob
// PURPOSE: Load one Job and populate its media records.
// NEXT FUNCTION: AssignJob
// ============================================================================

exports.getThisJob = async (id) => {

    const job = await Job.findById(id)

        .populate(
            "visualProofs.beforeMedia",
            "url originalName mimeType size status"
        )

        // .populate(
        //     "visualProofs.afterMedia",
        //     "url originalName mimeType size status"
        // )

        // .populate(
        //     "rework.proofMedia",
        //     "url originalName mimeType size status"
        // );

    if (!job) {
    throw new AppError(
        "This job is no longer available",
        409
    );
}

    return job;
};



// ============================================================================
// WORKER EXPRESS INTEREST
// ============================================================================
// ============================================================================
// WORKER EXPRESS INTEREST
// ============================================================================

exports.requestJob = async (job, user, message, session) => {

    if (!session || !session.inTransaction()) {
        throw new Error("Active transaction required");
    }

    if (
        !user ||
        !user.id ||
        String(user.role).toLowerCase() !== "worker"
    ) {
        throw new AppError(
            "Only workers can express interest in jobs",
            403
        );
    }

    if (
        message !== undefined &&
        message !== null &&
        typeof message !== "string"
    ) {
        throw new AppError("Message must be a string", 400);
    }

    const normalizedMessage = String(message || "").trim();

    if (normalizedMessage.length > 500) {
        throw new AppError(
            "Message cannot exceed 500 characters",
            400
        );
    }

    try {

        // Verify the persisted worker account.
        const worker = await User.findOne({
            _id: user.id,
            role: "worker"
        })
            .select("_id")
            .session(session);

        if (!worker) {
            throw new AppError(
                "Worker account not found",
                403
            );
        }

        /*
         * Confirm that the job is available.
         *
         * Touching updatedAt creates a write conflict with
         * concurrent assignment transactions on the same Job.
         *
         * Job status and assigned worker remain unchanged.
         */
        const availableJob = await Job.findOneAndUpdate(
            {
                _id: job._id,
                status: "Created",
                "worker.workerid": null
            },
            {
                $set: {
                    updatedAt: new Date()
                }
            },
            {
                new: false,
                timestamps: false,
                session
            }
        ).select("_id");

        if (!availableJob) {
            throw new AppError(
                "This job is no longer available",
                409
            );
        }

        // Check for an existing request.
        const existingRequest = await WorkerJobRequest.findOne({
            job: job._id,
            worker: worker._id
        }).session(session);

        if (existingRequest) {
            throw new AppError(
                "You have already expressed interest in this job",
                409
            );
        }

        // Create interest record.
        const [request] = await WorkerJobRequest.create(
            [
                {
                    job: job._id,
                    worker: worker._id,
                    message: normalizedMessage,
                    status: "Pending"
                }
            ],
            {
                session
            }
        );

        // Write Outbox event in the same transaction.
        await outboxEvent({
            session,

            eventType: "JOB_WORKER_INTERESTED",

            aggregateType: "Job",

            aggregateId: job._id,

            payload: {
                jobId: String(job._id),
                workerId: String(worker._id),
                requestId: String(request._id)
            }
        });

        return request;

    } catch (error) {

        if (
            error?.code === 11000 &&
            error.keyPattern?.job &&
            error.keyPattern?.worker
        ) {
            throw new AppError(
                "You have already expressed interest in this job",
                409
            );
        }

        throw error;
    }
};

// ============================================================================
// WORKER VIEW OWN INTERESTS
// ============================================================================

exports.myJobInterests = async (user, query = {}) => {

    if (
        !user ||
        !user.id ||
        String(user.role).toLowerCase() !== "worker"
    ) {
        throw new AppError(
            "Only workers can view their job interests",
            403
        );
    }

    const requestedPage = Number.parseInt(query.page, 10);

const page =
    Number.isInteger(requestedPage) && requestedPage >= 0
        ? requestedPage
        : 0;

const limit = 20;

    return WorkerJobRequest.find({
        worker: user.id
    })

        .populate({
            path: "job",
            select: `title category subCategory status address.city createdAt`
        })

        .select(`job worker status message reviewedAt createdAt updatedAt`)

        .sort({
            createdAt: -1,
            _id: -1
        })

        .skip(page * limit)
.limit(limit)

        .lean();

};

// ============================================================================
// ADMIN VIEWS JOB INTERESTS
// ============================================================================

exports.jobInterests = async (job, user, query = {}) => {

    if (
        !user ||
        !["admin", "operator"].includes(user.role)
    ) {
        throw new AppError(
            "Only admins and operators can view job interests",
            403
        );
    }

    const requestedPage = Number.parseInt(query.page, 10);

const page =
    Number.isInteger(requestedPage) && requestedPage >= 0
        ? requestedPage
        : 0;

const limit = 20;
    const filter = {
        job: job._id
    };

    const allowedStatuses = [
        "Pending",
        "Accepted",
        "Rejected",
        "Closed"
    ];

    if (query.status) {

        if (!allowedStatuses.includes(query.status)) {
            throw new AppError(
                "Invalid request status",
                400
            );
        }

        filter.status = query.status;
    }

    return WorkerJobRequest.find(filter)
.populate("worker", "_id name mobileNumber")
.sort({
    createdAt: 1,_id: 1,
})
.skip(page * limit)
.limit(limit)
.lean();
};

// ============================================================================
// FUNCTION: AssignJob
// PURPOSE: Assign an available Job to an online worker.
// NEXT FUNCTION: RejectJob
// ============================================================================
// ============================================================================
// FUNCTION: AssignJob
// PURPOSE: Admin assigns a job to an interested worker.
// ============================================================================
// ============================================================================
// FUNCTION: AssignJob
// PURPOSE: Admin assigns a Job to an interested or directly selected worker.
// ============================================================================

exports.AssignJob = async (job, workerId, user, session) => {

    // 1. Verify transaction.
    if (!session || !session.inTransaction()) {
        throw new Error("Active transaction required");
    }

    // 2. Verify administrator.
    if (
        !user ||
        !["admin", "operator"].includes(user.role)
    ) {
        throw new AppError(
            "Only admins and operators can assign Jobs",
            403
        );
    }

    // 3. Validate worker ID.
    if (!mongoose.Types.ObjectId.isValid(workerId)) {
        throw new AppError("Invalid worker ID", 400);
    }

    // 4. Check whether the worker expressed interest.
    // This record is OPTIONAL.

    const interest = await WorkerJobRequest.findOne({
        job: job._id,
        worker: workerId
    }).session(session);

    // A worker who personally rejected this Job cannot
    // be assigned the same Job again.
    if (interest && interest.status === "Rejected") {
        throw new AppError(
            "This worker previously rejected the assignment",
            409
        );
    }

    // If a record exists, it must be Pending.
    if (interest && interest.status !== "Pending") {
        throw new AppError(
            "Worker interest is not available for assignment",
            409
        );
    }

    // 5. Find the worker.
    const worker = await User.findOne({
        _id: workerId,
        role: "worker"
    })
        .select("_id name mobileNumber isOnline lastHeartbeat")
        .session(session);

    if (!worker) {
        throw new AppError(
            "Worker not found",
            404
        );
    }

    // 6. Verify worker availability.
    const cutoff = new Date(
        Date.now() - WORKER_HEARTBEAT_TTL_MS
    );

    const hasRecentHeartbeat =
        worker.lastHeartbeat &&
        worker.lastHeartbeat >= cutoff;

    if (!worker.isOnline || !hasRecentHeartbeat) {
        throw new AppError(
            "Worker is offline or their heartbeat is stale",
            409
        );
    }

    // 7. Atomically assign the Job.
    const updatedJob = await Job.findOneAndUpdate(
        {
            _id: job._id,
            status: "Created",
            "worker.workerid": null
        },
        {
            $set: {
                worker: {
                    workerid: worker._id,
                    name: worker.name,
                    mobileNumber: worker.mobileNumber
                },
                status: "Assigned"
            }
        },
        {
            new: true,
            runValidators: true,
            session
        }
    );

    if (!updatedJob) {
        throw new AppError(
            "Job is no longer available for assignment",
            409
        );
    }

    // 8. Keep selected interested worker Pending.
    // For direct assignment, there is no interest record,
    // so selectedRequest remains null.

    const selectedRequest = interest || null;

    // 9. Close other pending interests.
    // Do not mark them Rejected because they did not reject.
    await WorkerJobRequest.updateMany(
        {
            job: job._id,
            worker: {
                $ne: worker._id
            },
            status: "Pending"
        },
        {
            $set: {
                status: "Closed"
            }
        },
        {
            session
        }
    );

    // 10. Outbox event.
    await outboxEvent({
        session,

        eventType: "JOB_ASSIGNED",

        aggregateType: "Job",

        aggregateId: updatedJob._id,

        payload: {
            jobId: updatedJob._id.toString(),

            fromStatus: "Created",

            toStatus: "Assigned",

            actorId: user.id.toString(),

            customerId:
                updatedJob.customer?.userid?.toString(),

            workerId:
                updatedJob.worker?.workerid?.toString(),

            interestId:
                selectedRequest
                    ? selectedRequest._id.toString()
                    : null
        }
    });

    return updatedJob;
};
// ============================================================================
// FUNCTION: RejectJob
// PURPOSE: Allow assigned worker to return a Job to the available pool.
// NEXT FUNCTION: Accepted
// ============================================================================
// ============================================================================
// FUNCTION: RejectJob
// PURPOSE: Assigned worker rejects and job becomes available again.
// ============================================================================

exports.RejectJob = async (job, user, session) => {

    if (!session || !session.inTransaction()) {
        throw new Error("Active transaction required");
    }

    if (!user || user.role !== "worker" || !user.id) {
        throw new AppError(
            "Only workers can reject assigned jobs",
            403
        );
    }

    // Verify persisted worker.
    const worker = await User.findOne({
        _id: user.id,
        role: "worker"
    })
        .select("_id")
        .session(session);

    if (!worker) {
        throw new AppError(
            "Worker account not found",
            403
        );
    }

    // 1. Job becomes available again.
    const updatedJob = await Job.findOneAndUpdate(
        {
            _id: job._id,
            status: "Assigned",
            "worker.workerid": user.id
        },
        {
            $set: {
                worker: null,
                status: "Created"
            }
        },
        {
            new: true,
            runValidators: true,
            session
        }
    );

    if (!updatedJob) {
        throw new AppError(
            "Job is no longer assigned to this worker",
            409
        );
    }
// Mark the assigned worker as having rejected the Job.
// This record is optional for direct assignments.

await WorkerJobRequest.findOneAndUpdate(
    {
        job: job._id,
        worker: user.id,
        status: "Pending"
    },
    {
        $set: {
            status: "Rejected"
        }
    },
    {
        new: true,
        session
    }
);


// Restore other interested workers.

await WorkerJobRequest.updateMany(
    {
        job: job._id,
        status: "Closed"
    },
    {
        $set: {
            status: "Pending"
        }
    },
    {
        session
    }
);

    // Other interested workers remain Rejected.
    // They are retained for administrator reassignment.

    // 3. Outbox event.
    await outboxEvent({
        session,

        eventType: "JOB_REJECTED",

        aggregateType: "Job",

        aggregateId: updatedJob._id,

        payload: {
            jobId: updatedJob._id.toString(),

            fromStatus: "Assigned",

            toStatus: "Created",

            actorId: user.id.toString(),

            customerId:
                updatedJob.customer?.userid?.toString(),

            workerId: user.id.toString()
        }
    });

    return updatedJob;
};

// ============================================================================
// FUNCTION: Accepted
// PURPOSE: Allow the assigned worker to accept their Job.
// NEXT FUNCTION: updateStatus
// ============================================================================
// ============================================================================
// FUNCTION: Accepted
// PURPOSE: Assigned worker accepts their Job.
// ============================================================================
exports.Accepted = async (job, user, session) => {

    if (!user || user.role !== "worker") {
        throw new AppError("Only workers can accept Jobs", 403);
    }

    if (!session?.inTransaction()) {
        throw new AppError("Active transaction is required", 500);
    }

    const updatedJob = await Job.findOneAndUpdate(
        {
            _id: job._id,
            status: "Assigned",
            "worker.workerid": user.id
        },
        {
            $set: {
                status: "WorkerAccepted"
            }
        },
        {
            new: true,
            runValidators: true,
            session
        }
    );

    if (!updatedJob) {
        throw new AppError(
            "Job is not assigned to you or is no longer awaiting acceptance",
            409
        );
    }

    // Interest record is optional because admins can directly assign workers.
    const existingRequest = await WorkerJobRequest.findOne({
        job: job._id,
        worker: user.id
    }).session(session);

    if (existingRequest) {

        if (existingRequest.status !== "Pending") {
            throw new AppError(
                "Worker interest is not available for acceptance",
                409
            );
        }

        const acceptedRequest =
            await WorkerJobRequest.findOneAndUpdate(
                {
                    _id: existingRequest._id,
                    status: "Pending"
                },
                {
                    $set: {
                        status: "Accepted"
                    }
                },
                {
                    new: true,
                    session
                }
            );

        if (!acceptedRequest) {
            throw new AppError(
                "Worker interest could not be accepted",
                409
            );
        }
    }

    // Write Outbox event using the SAME transaction session.
await outboxEvent({
    session,

    eventType: "JOB_ACCEPTED",

    aggregateType: "Job",

    aggregateId: updatedJob._id,

    payload: {
        jobId: String(updatedJob._id),

        fromStatus: "Assigned",

        toStatus: "WorkerAccepted",

        actorId: String(user.id),

        customerId: String(updatedJob.customer?.userid),

        workerId: String(updatedJob.worker?.workerid),
    },
});

    return updatedJob;
};
// ============================================================================
// FUNCTION: updateStatus
// PURPOSE: Validate workflow transition and atomically update Job status.
// NEXT FUNCTION: EstimateSubmitted
// ============================================================================

exports.updateStatus = async (job, user, newStatus) => {

    if (!job || !user || !user.id || !user.role) {
        throw new AppError("Unauthorized", 401);
    }

    const currentStatus = job.status;

    // Get workflow configuration.
    const currentWorkflow = workflow[currentStatus];

    if (!currentWorkflow) {
        throw new AppError(
            "Invalid workflow state",
            400
        );
    }

    // Validate requested transition.
    if (!currentWorkflow.next.includes(newStatus)) {
        throw new AppError(
            `Cannot move from ${currentStatus} to ${newStatus}`,
            400
        );
    }

    // The current status defines the allowed actors.
    const allowedActors = currentWorkflow.actor;

    if (!allowedActors.includes(user.role)) {
        throw new AppError(
            `Only ${allowedActors.join(", ")} can update this status`,
            403
        );
    }

    // Middleware checks initial access.
    // Database filters protect the actual mutation against stale requests.
    const filter = {

        _id: job._id,

        status: currentStatus,
    };

    // Customer ownership must still match during the database write.
    if (user.role === "customer") {

        filter["customer.userid"] = user.id;

    }

    // Worker assignment must still match during the database write.
    else if (user.role === "worker") {

        filter["worker.workerid"] = user.id;

    }

    // Admin and operator can bypass ownership/assignment.
    else if (!["admin", "operator"].includes(user.role)) {

        throw new AppError("Not authorized", 403);
    }

    return withTransaction(async (session) => {

        const updatedJob = await Job.findOneAndUpdate(

            filter,

            {
                $set: {
                    status: newStatus,
                },
            },

            {
                new: true,
                runValidators: true,
                session,
            }
        );

        if (!updatedJob) {
            throw new AppError(
                "Job status was not updated because its status or access conditions changed; try again",
                409
            );
        }

        // Outbox event.
        await outboxEvent({
            session,

            eventType: "JOB_STATUS_UPDATED",

            aggregateType: "Job",

            aggregateId: updatedJob._id,

            payload: {

                jobId: updatedJob._id.toString(),

                fromStatus: currentStatus,

                toStatus: newStatus,

                actorId: user.id.toString(),

                customerId: updatedJob.customer?.userid?.toString(),

                workerId: updatedJob.worker?.workerid?.toString(),
            },
        });

        return updatedJob;
    });
};


// ============================================================================
// FUNCTION: EstimateSubmitted
// PURPOSE: Save estimate and move Job to customer approval.
// NEXT FUNCTION: WorkCompleted
// ============================================================================

exports.EstimateSubmitted = async (
    job,
    user,
    budget,
    actualProblem
) => {

    if (!user || !user.id) {
        throw new AppError("Unauthorized", 401);
    }

    // Match the actor policy in workflow.Checking.
    const allowedRoles = [
        "worker",
        "admin",
        "operator",
    ];

    if (!allowedRoles.includes(user.role)) {
        throw new AppError(
            "Not authorized to submit this estimate",
            403
        );
    }

    // Validate budget.
    if (
        budget === undefined ||
        budget === null ||
        budget <= 0
    ) {
        throw new AppError(
            "Valid budget is required",
            400
        );
    }

    // Validate actual problem.
    if (
        typeof actualProblem !== "string" ||
        !actualProblem.trim()
    ) {
        throw new AppError(
            "Actual problem is required",
            400
        );
    }

    // Base filter.
    const filter = {

        _id: job._id,

        status: "Checking",
    };

    // Worker must still be assigned.
    if (user.role === "worker") {

        filter["worker.workerid"] = user.id;
    }

    // Admin/operator do not require worker assignment.

    return withTransaction(async (session) => {

        const updatedJob = await Job.findOneAndUpdate(

            filter,

            {
                $set: {

                    EstimateSubmitted: {

                        budget,

                        actualProblem: actualProblem.trim(),
                    },

                    status: "WaitingCustomerApproval",
                },
            },

            {
                new: true,
                runValidators: true,
                session,
            }
        );

        if (!updatedJob) {
            throw new AppError(
                "Estimate cannot be submitted because the Job is no longer in Checking status or the worker assignment has changed",
                409
            );
        }

        // Outbox event.
        await outboxEvent({
            session,

            eventType: "JOB_ESTIMATE_SUBMITTED",

            aggregateType: "Job",

            aggregateId: updatedJob._id,

            payload: {

                jobId: updatedJob._id.toString(),

                fromStatus: "Checking",

                toStatus: "WaitingCustomerApproval",

                actorId: user.id.toString(),

                customerId: updatedJob.customer?.userid?.toString(),

                workerId: updatedJob.worker?.workerid?.toString(),
            },
        });

        return updatedJob;
    });
};


// ============================================================================
// FUNCTION: WorkCompleted
// PURPOSE: Save after-work evidence and move Job to WorkCompleted.
// NEXT FUNCTION: ReworkRequired
// ============================================================================

exports.WorkCompleted = async (
    job,
    user,
    afterMedia
) => {

    if (!user || !user.id) {
        throw new AppError("Unauthorized", 401);
    }

    // Only workers, admins and operators can complete Jobs.
    if (!["worker", "admin", "operator"].includes(user.role)) {

        throw new AppError(
            "Not authorized to complete this job",
            403
        );
    }

    // Validate after-work evidence.
    if (
        !Array.isArray(afterMedia) ||
        afterMedia.length === 0
    ) {
        throw new AppError(
            "At least one after-work media item is required",
            400
        );
    }

    // Base database filter.
    const filter = {

        _id: job._id,

        status: "InProgress",
    };

    // Worker assignment must still match at write time.
    if (user.role === "worker") {

        filter["worker.workerid"] = user.id;
    }

    // Admin/operator bypass assignment requirement.

    return withTransaction(async (session) => {

        const updatedJob = await Job.findOneAndUpdate(

            filter,

            {
                $set: {

                    "visualProofs.afterMedia": afterMedia,

                    status: "WorkCompleted",
                },
            },

            {
                new: true,
                runValidators: true,
                session,
            }
        );

        if (!updatedJob) {
            throw new AppError(
                "Job is no longer available for completion or the worker assignment has changed",
                409
            );
        }

        // Outbox event.
        await outboxEvent({
            session,

            eventType: "JOB_WORK_COMPLETED",

            aggregateType: "Job",

            aggregateId: updatedJob._id,

            payload: {

                jobId: updatedJob._id.toString(),

                fromStatus: "InProgress",

                toStatus: "WorkCompleted",

                actorId: user.id.toString(),

                customerId: updatedJob.customer?.userid?.toString(),

                workerId: updatedJob.worker?.workerid?.toString(),
            },
        });

        return updatedJob;
    });
};


// ============================================================================
// FUNCTION: ReworkRequired
// PURPOSE: Save customer rework evidence and move Job to ReworkRequired.
// NEXT FUNCTION: End of Job.Services.js
// ============================================================================

exports.ReworkRequired = async (
    job,
    user,
    reworkProof
) => {

    if (!user || !user.id) {
        throw new AppError("Unauthorized", 401);
    }

    // Customers, admins and operators can request rework.
    if (!["customer", "admin", "operator"].includes(user.role)) {

        throw new AppError(
            "Not authorized to request rework",
            403
        );
    }

    // Validate rework proof.
    if (
        !Array.isArray(reworkProof) ||
        reworkProof.length === 0
    ) {
        throw new AppError(
            "At least one rework proof media item is required",
            400
        );
    }

    // Base database filter.
    const filter = {

        _id: job._id,

        status: "WorkCompleted",
    };

    // Customer ownership must still match at write time.
    if (user.role === "customer") {

        filter["customer.userid"] = user.id;
    }

    // Admin/operator bypass ownership requirement.

    return withTransaction(async (session) => {

        const updatedJob = await Job.findOneAndUpdate(

            filter,

            {
                $set: {

                    rework: {

                        proofMedia: reworkProof,

                        requestedBy: user.id,

                        requestedAt: new Date(),
                    },

                    status: "ReworkRequired",
                },
            },

            {
                new: true,
                runValidators: true,
                session,
            }
        );

        if (!updatedJob) {
            throw new AppError(
                "Rework cannot be requested because the Job is no longer awaiting verification or ownership has changed",
                409
            );
        }

        // Outbox event.
        await outboxEvent({
            session,

            eventType: "JOB_REWORK_REQUIRED",

            aggregateType: "Job",

            aggregateId: updatedJob._id,

            payload: {

                jobId: updatedJob._id.toString(),

                fromStatus: "WorkCompleted",

                toStatus: "ReworkRequired",

                actorId: user.id.toString(),

                customerId: updatedJob.customer?.userid?.toString(),

                workerId: updatedJob.worker?.workerid?.toString(),
            },
        });

        return updatedJob;
    });
};


// ============================================================================
// END OF JOB SERVICE
// ============================================================================