const mongoose = require("mongoose")
const refreshTokenSchema = new mongoose.Schema({
    sessionId :{
        type:mongoose.Schema.Types.ObjectId,
        ref:"AuthSession",
        required:true,
    },
    userId:{
        type:mongoose.Schema.Types.ObjectId,
        ref:"User",
        required:true,
    },
    tokenHash: {
        type: String,
        required: true,
        select: false
    },
    status: {
        type: String,
        enum: ["ACTIVE", "ROTATED", "REVOKED"],
        default: "ACTIVE",
        required: true
    },
    expiresAt:{
        type:Date,
        required:true,
    },
    consumedAt:{
        type:Date,
        default:null,
    },
    replacedByTokenId:{
        type:mongoose.Schema.Types.ObjectId,

    },
    rotationRequestIdHash: {
    type: String,
    default: null
}
},{
    timestamps: true
})


refreshTokenSchema.index(
    { sessionId: 1 },
    {
        unique: true,
        partialFilterExpression: {
            status: "ACTIVE"
        },
        name: "one_active_refresh_token_per_session"
    }
);
// Unique token hash
refreshTokenSchema.index(
    { tokenHash: 1 },
    { unique: true }
);

// Find tokens belonging to a session
refreshTokenSchema.index({
    sessionId: 1,
    status: 1
});

// TTL cleanup
refreshTokenSchema.index(
    { expiresAt: 1 },
    { expireAfterSeconds: 0 }
);
module.exports = mongoose.model("RefreshToken",refreshTokenSchema)

