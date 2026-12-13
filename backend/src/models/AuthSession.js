const mongoose = require("mongoose");

const authSessionSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },

        deviceName: {
        type: String,
        trim: true,
        maxlength: 100,
        default: "Unknown device"
    },

        userAgent: {
            type: String,
            trim: true,
            maxlength: 512,
            default: null
        },

        ipAddress: {
            type: String,
            trim: true,
            default: null
        },

        lastUsedAt: {
            type: Date,
            required: true,
        },

        idleExpiresAt: {
            type: Date,
            required: true,
        },

        absoluteExpiresAt: {
            type: Date,
            required: true,
        },

        revokedAt: {
            type: Date,
            default: null,
        },

        revokeReason: {
            type: String,
            default: null,
        },
    },
    {
        timestamps: true,
    }
);

// Find a user's active sessions
authSessionSchema.index({
    userId: 1,
    revokedAt: 1,
});

module.exports = mongoose.model("AuthSession", authSessionSchema);