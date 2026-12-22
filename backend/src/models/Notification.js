const mongoose = require("mongoose");

const { Schema } = mongoose;


const NotificationSchema = new Schema(
    {
        recipient: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
            immutable: true,
        },

        sourceOutboxId: {
            type: Schema.Types.ObjectId,
            ref: "OutBox",
            required: true,
            immutable: true,
        },

        eventType: {
            type: String,
            required: true,
            trim: true,
        },

        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 120,
        },

        message: {
            type: String,
            required: true,
            trim: true,
            maxlength: 500,
        },

        data: {
            type: Schema.Types.Mixed,
            default: () => ({}),
        },

        readAt: {
            type: Date,
            default: null,
        },
    },
    {
        timestamps: true,
    }
);


// One event must not create duplicate notifications
// for the same recipient.

NotificationSchema.index(
    {
        recipient: 1,
        sourceOutboxId: 1,
    },
    {
        unique: true,
        name: "unique_recipient_outbox_notification",
    }
);


// Efficiently retrieve a user's unread notifications.

NotificationSchema.index({
    recipient: 1,
    readAt: 1,
    createdAt: -1,
});


module.exports = mongoose.model(
    "Notification",
    NotificationSchema
);