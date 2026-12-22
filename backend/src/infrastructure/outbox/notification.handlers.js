const Notification = require("../../models/Notification");
const Job = require("../../models/job");
const WorkRecord = require("../../models/WorkRecord");

const {
    OUTBOX_EVENT_TYPES
} = require("./outbox-event.types");


const getId = (value) => {

    if (value === null || value === undefined) {
        return null;
    }

    const id = String(
        typeof value === "object" && value._id
            ? value._id
            : value
    ).trim();

    if (
        !id ||
        id === "undefined" ||
        id === "null"
    ) {
        return null;
    }

    return id;
};


function missingAggregateError(message) {

    const error = new Error(message);

    error.permanent = true;

    return error;
}


function createNotificationHandlers({
    NotificationModel = Notification,
    JobModel = Job,
    WorkRecordModel = WorkRecord
} = {}) {


    // Persist one notification idempotently.
    async function saveNotification({
        event,
        session,
        recipient,
        actorId = event.payload?.actorId,
        title,
        message,
        data = {}
    }) {

        const recipientId = getId(recipient);

        if (!recipientId) {
            return;
        }
        if (recipientId === getId(actorId)) {
    return;
}

        // Never notify the actor about their own action.
        if (
            recipientId === getId(event.payload?.actorId)
        ) {
            return;
        }

        await NotificationModel.updateOne(

            {
                recipient: recipientId,
                sourceOutboxId: event._id
            },

            {
                $setOnInsert: {

                    recipient: recipientId,

                    sourceOutboxId: event._id,

                    eventType: event.eventType,

                    title,

                    message,

                    data,

                    readAt: null
                }
            },

            {
                upsert: true,
                session,
                runValidators: true
            }
        );
    }


    // Send the same notification to multiple participants.
    // Operations are sequential because parallel database
    // operations inside a MongoDB transaction are unsafe.
    async function notifyParticipants({
        event,
        session,
        recipients,
        actorId,
        title,
        message,
        data
    }) {

        const uniqueRecipients = [
            ...new Set(
                recipients
                    .map(getId)
                    .filter(Boolean)
            )
        ];

        for (const recipient of uniqueRecipients) {

            await saveNotification({
                event,
                session,
                recipient,
                actorId,
                title,
                message,
                data
            });
        }
    }


    const handlers = {


        // ------------------------------------------------
        // JOB_CREATED
        // ------------------------------------------------

        JOB_CREATED: async ({ event, session }) => {

            const payload = event.payload;

            await saveNotification({
                event,
                session,

                recipient: payload.customerId,

                title: "Job created",

                message: `Your ${payload.category || "service"} request has been created.`,

                data: {
                    jobId: getId(payload.jobId || event.aggregateId)
                }
            });
        },


        // ------------------------------------------------
        // JOB_ASSIGNED
        // ------------------------------------------------

        JOB_ASSIGNED: async ({ event, session }) => {

            const payload = event.payload;

            await notifyParticipants({
                event,
                session,

                recipients: [
                    payload.customerId,
                    payload.workerId
                ],

                title: "Job assigned",

                message: "A worker has been assigned to your job.",

                data: {
                    jobId: getId(payload.jobId || event.aggregateId)
                }
            });
        },


        // ------------------------------------------------
        // JOB_REJECTED
        // ------------------------------------------------

        JOB_REJECTED: async ({ event, session }) => {

            const payload = event.payload;

            await saveNotification({
                event,
                session,

                recipient: payload.customerId,

                title: "Worker declined job",

                message: "The assigned worker declined the job. It is available for reassignment.",

                data: {
                    jobId: getId(payload.jobId || event.aggregateId)
                }
            });
        },


        // ------------------------------------------------
        // JOB_ACCEPTED
        // ------------------------------------------------

        JOB_ACCEPTED: async ({ event, session }) => {

            const payload = event.payload;

            await saveNotification({
                event,
                session,

                recipient: payload.customerId,

                title: "Worker accepted job",

                message: "The assigned worker has accepted your job.",

                data: {
                    jobId: getId(payload.jobId || event.aggregateId)
                }
            });
        },


        // ------------------------------------------------
        // JOB_STATUS_UPDATED
        // ------------------------------------------------

        JOB_STATUS_UPDATED: async ({ event, session }) => {

            const payload = event.payload;

            const fromStatus = payload.fromStatus;
            const toStatus = payload.toStatus;

            await notifyParticipants({
                event,
                session,

                recipients: [
                    payload.customerId,
                    payload.workerId
                ],

                title: "Job status updated",

                message: `Job status changed from ${fromStatus} to ${toStatus}.`,

                data: {
                    jobId: getId(payload.jobId || event.aggregateId),
                    fromStatus,
                    toStatus
                }
            });
        },


        // ------------------------------------------------
        // JOB_ESTIMATE_SUBMITTED
        // ------------------------------------------------

        JOB_ESTIMATE_SUBMITTED: async ({ event, session }) => {

            const payload = event.payload;

            await saveNotification({
                event,
                session,

                recipient: payload.customerId,

                title: "Estimate submitted",

                message: "A repair estimate has been submitted for your approval.",

                data: {
                    jobId: getId(payload.jobId || event.aggregateId)
                }
            });
        },


        // ------------------------------------------------
        // JOB_WORK_COMPLETED
        // ------------------------------------------------

        JOB_WORK_COMPLETED: async ({ event, session }) => {

            const payload = event.payload;

            await saveNotification({
                event,
                session,

                recipient: payload.customerId,

                title: "Work completed",

                message: "The worker has marked your job as completed.",

                data: {
                    jobId: getId(payload.jobId || event.aggregateId)
                }
            });
        },


        // ------------------------------------------------
        // JOB_REWORK_REQUIRED
        // ------------------------------------------------

        JOB_REWORK_REQUIRED: async ({ event, session }) => {

            const payload = event.payload;

            await saveNotification({
                event,
                session,

                recipient: payload.workerId,

                title: "Rework requested",

                message: "Rework has been requested for your job.",

                data: {
                    jobId: getId(payload.jobId || event.aggregateId)
                }
            });
        },


        // ------------------------------------------------
        // JOB_WORKER_INTERESTED
        // ------------------------------------------------

        JOB_WORKER_INTERESTED: async ({ event, session }) => {

            // Get the customer from the authoritative Job.
            const job = await JobModel.findById(
                event.aggregateId
            )
                .select("title customer.userid")
                .session(session)
                .lean();

            if (!job) {
                throw missingAggregateError(
                    "Job for worker-interest event no longer exists"
                );
            }

            await saveNotification({
                event,
                session,

                recipient: job.customer?.userid,

                title: "New worker interest",

                message: "A worker has expressed interest in your job.",

                data: {
                    jobId: String(job._id),
                    requestId: getId(event.payload.requestId)
                }
            });
        },


        // ------------------------------------------------
        // WORK_RECORD_CREATED
        // ------------------------------------------------

        WORK_RECORD_CREATED: async ({ event, session }) => {

            const payload = event.payload;

            // A customer is optional for a WorkRecord.
            // If there is no associated customer, this is
            // an intentionally completed event with no notification.

            await saveNotification({
                event,
                session,

                recipient: payload.customerId,

                title: "New work record",

                message: "A work record has been created for your project.",

                data: {
                    workRecordId: getId(payload.workRecordId)
                }
            });
        },


        // ------------------------------------------------
        // REVIEW_CREATED
        // ------------------------------------------------

        REVIEW_CREATED: async ({ event, session }) => {

            const payload = event.payload;

            const workRecord = await WorkRecordModel.findById(
                payload.workRecordId
            )
                .select("worker title")
                .session(session)
                .lean();

            if (!workRecord) {
                throw missingAggregateError(
                    "WorkRecord for review event no longer exists"
                );
            }

            await saveNotification({
                event,
                session,

                recipient: workRecord.worker,

                title: "New customer review",

                message: `A customer submitted a ${payload.rating}-star review.`,

                data: {
                    workRecordId: getId(payload.workRecordId),
                    reviewId: getId(payload.reviewId),
                    rating: payload.rating
                }
            });
        },


        // ------------------------------------------------
        // COMMENT_CREATED
        // ------------------------------------------------

        COMMENT_CREATED: async ({ event, session }) => {

            const payload = event.payload;

            const workRecord = await WorkRecordModel.findById(
                payload.workRecordId
            )
                .select("worker customer title")
                .session(session)
                .lean();

            if (!workRecord) {
                throw missingAggregateError(
                    "WorkRecord for comment event no longer exists"
                );
            }

            await notifyParticipants({
                event,
                session,

                recipients: [
                    workRecord.worker,
                    workRecord.customer
                ],

                actorId: payload.commentedBy,

                title: "New comment",

                message: "Someone commented on your work record.",

                data: {
                    workRecordId: getId(payload.workRecordId),
                    commentId: getId(payload.commentId)
                }
            });
        }

    };

    


    // Fail fast when a new Outbox event type is added
    // without implementing its business handler.

    for (const eventType of OUTBOX_EVENT_TYPES) {

        if (typeof handlers[eventType] !== "function") {
            throw new Error(
                `Missing notification handler for ${eventType}`
            );
        }
    }


    return Object.freeze(handlers);
}


module.exports = {
    createNotificationHandlers
};