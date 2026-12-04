
const mongoose = require("mongoose");
const { Schema } = mongoose;

const OutBoxSchema = new Schema(
    {
        eventType: {
            type: String,
            required: true,
            trim: true,
        },

        aggregateType: {
            type: String,
            required: true,
            trim: true,
        },

        aggregateId: {
            type: String,
            required: true,
            trim: true,
        },

        payload: {
            type: Schema.Types.Mixed,
            required: true,
        },

        status: {
            type: String,
            enum: [
                "PENDING",
                "PROCESSING",
                "PUBLISHED",
                "COMPLETED",
                "FAILED",
            ],
            default: "PENDING",
            required: true,
        },

        // Number of relay claims, including recovered claims.
        attempts: {
            type: Number,
            default: 0,
            min: 0,
        },

        // Unique identity for each queue dispatch generation.
        dispatchGeneration: {
            type: Number,
            default: 0,
            min: 0,
        },

        availableAt: {
            type: Date,
            default: Date.now,
        },

        lockedAt: {
            type: Date,
            default: null,
        },

        lockedBy: {
            type: String,
            default: null,
        },

        publishedAt: {
            type: Date,
            default: null,
        },

        // Set after the corresponding Inbox receipt is observed.
        inboxReceivedAt: {
            type: Date,
            default: null,
        },

        // Set when automatic missing-receipt recovery is exhausted.
        reconciliationExhaustedAt: {
            type: Date,
            default: null,
        },

        processedAt: {
            type: Date,
            default: null,
        },

        lastError: {
            type: String,
            default: null,
        },
    },
    {
        timestamps: true,
    }
);

// Normal Outbox relay selection.
OutBoxSchema.index({
    status: 1,
    availableAt: 1,
    createdAt: 1,
});

// Find events belonging to an aggregate.
OutBoxSchema.index({
    aggregateType: 1,
    aggregateId: 1,
});

// Recover expired relay claims.
OutBoxSchema.index({
    status: 1,
    lockedAt: 1,
    attempts: 1,
});

// Find published events whose Inbox receipt is not confirmed.
OutBoxSchema.index(
    {
        status: 1,
        inboxReceivedAt: 1,
        reconciliationExhaustedAt: 1,
        publishedAt: 1,
        createdAt: 1,
    },
    {
        name: "outbox_unconfirmed_dispatch_scan",
    }
);

module.exports = mongoose.model("OutBox", OutBoxSchema);
