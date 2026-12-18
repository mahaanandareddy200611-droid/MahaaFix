const mongoose = require("mongoose");

const workerJobRequestSchema = new mongoose.Schema(
    {
        job: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Job",
            required: true,
            immutable: true
        },

        worker: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            immutable: true
        },

        status: {
            type: String,
            enum: [
                "Pending",
                "Accepted",
                "Rejected",
                "Closed"
            ],
            default: "Pending",
            required: true
        },

        message: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ""
        },

        reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        },

        reviewedAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true
    }
);


// A worker can express interest only once per job.
workerJobRequestSchema.index(
    {
        job: 1,
        worker: 1
    },
    {
        unique: true,
        name: "uniq_worker_interest_per_job"
    }
);


// Used by administrators to find requests for a job.
workerJobRequestSchema.index(
    {
        job: 1,
        status: 1,
        createdAt: -1
    }
);


// Used by workers to view their own requests.
workerJobRequestSchema.index(
    {
        worker: 1,
        status: 1,
        createdAt: -1
    }
);


module.exports =
    mongoose.models.WorkerJobRequest ||
    mongoose.model("WorkerJobRequest", workerJobRequestSchema);