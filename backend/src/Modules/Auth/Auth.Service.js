const AppError = require("../../utils/AppError");
const User = require("../../models/user");
const bcrypt = require("bcryptjs")
const jwt = require("jsonwebtoken")
const crypto = require("crypto");
const { sendMail } = require("../../common/mail/mailer");
const { worker } = require("cluster");
const AuthSession = require("../../models/AuthSession");
const RefreshToken = require("../../models/RefreshToken");
const mongoose = require("mongoose");
const {withTransaction} = require("../../infrastructure/transactions/transaction");

const ACCESS_TOKEN_LIFETIME = "15m";

const REFRESH_IDLE_LIFETIME =
    14 * 24 * 60 * 60 * 1000;

const MAX_SESSION_LIFETIME =
    30 * 24 * 60 * 60 * 1000;

const hashToken = (token) => {

    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");


};  


const deriveReplacementToken = (
    oldRawToken,
    requestId
) => {

    const keyHex =
        process.env.REFRESH_TOKEN_DERIVATION_KEY;

    if (!/^[a-f0-9]{64}$/i.test(keyHex || "")) {

        throw new Error(
            "Invalid REFRESH_TOKEN_DERIVATION_KEY"
        );

    }

    const key = Buffer.from(keyHex, "hex");

    return crypto
        .createHmac("sha256", key)
        .update("mahaafix-refresh-rotation-v1\0")
        .update(oldRawToken)
        .update("\0")
        .update(requestId)
        .digest("hex");

};


const generateAccessToken = (user, sessionId) => {

    return jwt.sign(
        {
            id: user._id.toString(),

            email: user.email,

            role: user.role,

            name: user.name,

            mobileNumber: user.mobileNumber,

            sid: sessionId.toString()
        },

        process.env.JWT_SECRET,

        {
            expiresIn: ACCESS_TOKEN_LIFETIME
        }
    );

};

const createSession = async (user, deviceMetadata = {}) => {

    if (!user?._id) {
        throw new AppError("Invalid user", 400);
    }

    if (!process.env.JWT_SECRET) {
        throw new Error("JWT_SECRET is not configured");
    }

    // 1. Capture current time
    const now = new Date();

    // 2. Generate IDs before entering the transaction
    const sessionId = new mongoose.Types.ObjectId();

    const refreshTokenId = new mongoose.Types.ObjectId();

    // 3. Generate 256-bit random refresh token
    const rawRefreshToken = crypto
        .randomBytes(32)
        .toString("hex");

    // 4. Hash refresh token using SHA-256
    const tokenHash = crypto
        .createHash("sha256")
        .update(rawRefreshToken)
        .digest("hex");

    // 5. Calculate session expiration
    const idleExpiresAt = new Date(
        now.getTime() + REFRESH_IDLE_LIFETIME
    );

    const absoluteExpiresAt = new Date(
        now.getTime() + MAX_SESSION_LIFETIME
    );

    // 6. Generate access JWT
    // Preserve all existing user claims.
    const accessToken = generateAccessToken(
    user,
    sessionId
);

    // 7. Collect device information
    const sessionMetadata = {
        deviceName: deviceMetadata.deviceName || "Unknown device",

        userAgent: deviceMetadata.userAgent || "Unknown",

        ipAddress: deviceMetadata.ipAddress || "Unknown"
    };

    // 8. Start MongoDB transaction
    await withTransaction(async (dbSession) => {

    await AuthSession.create(
        [{
            _id: sessionId,
            userId: user._id,
            ...sessionMetadata,
            lastUsedAt: now,
            idleExpiresAt,
            absoluteExpiresAt,
            revokedAt: null,
            revokeReason: null
        }],
        { session: dbSession }
    );

    await RefreshToken.create(
        [{
            _id: refreshTokenId,
            sessionId,
            userId: user._id,
            tokenHash,
            status: "ACTIVE",
            expiresAt: absoluteExpiresAt
        }],
        { session: dbSession }
    );

});

    // 9. Return result to the controller
    return {

        accessToken,

        refreshToken: rawRefreshToken,

        sessionId: sessionId.toString(),
        cookieMaxAgeMs:
    idleExpiresAt.getTime() - now.getTime(),

        user: {
            id: user._id,
            name: user.name,
            email: user.email,
            mobileNumber: user.mobileNumber,
            age: user.age,
            role: user.role
        }

    };

};
exports.createSession = createSession;


exports.refreshSession = async (
    rawRefreshToken,
    requestId
) => {

    // 1. Validate incoming refresh token
    if (
        typeof rawRefreshToken !== "string" ||
        !/^[a-f0-9]{64}$/i.test(rawRefreshToken)
    ) {

        throw new AppError(
            "Invalid or missing refresh token",
            401
        );

    }

    // 2. Validate request ID
    const UUID_V4 =
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    if (!UUID_V4.test(requestId || "")) {

        throw new AppError(
            "Invalid refresh request ID",
            400
        );

    }

    if (!process.env.JWT_SECRET) {
        throw new Error("JWT_SECRET is not configured");
    }

    // 3. Hash incoming token
    const incomingHash = hashToken(rawRefreshToken);

    // 4. Hash request ID
    const requestIdHash = hashToken(requestId);

    // 5. Deterministically generate replacement
    const newRawRefreshToken = deriveReplacementToken(
        rawRefreshToken,
        requestId
    );

    const newTokenHash = hashToken(
        newRawRefreshToken
    );

    // Generate ID before transaction retries
    const newRefreshTokenId =
        new mongoose.Types.ObjectId();


    const outcome = await withTransaction(
        async (dbSession) => {

            const now = new Date();

            // 6. Find incoming refresh token
            // tokenHash uses select:false in your schema,
            // so explicitly select it.
            const oldToken = await RefreshToken
                .findOne({
                    tokenHash: incomingHash
                })
                .select("+tokenHash")
                .session(dbSession);

            if (!oldToken) {

                return {
                    type: "INVALID"
                };

            }

            // 7. Find associated AuthSession
            const authSession = await AuthSession.findOne({

                _id: oldToken.sessionId,

                userId: oldToken.userId

            }).session(dbSession);

            if (!authSession) {

                return {
                    type: "INVALID"
                };

            }

            // 8. Check session and token expiry
            if (
                authSession.revokedAt ||
                authSession.idleExpiresAt <= now ||
                authSession.absoluteExpiresAt <= now ||
                oldToken.expiresAt <= now
            ) {

                return {
                    type: "INVALID"
                };

            }

            // 9. Check user still exists
            const user = await User.findById(
                oldToken.userId
            ).session(dbSession);

            if (!user) {

                return {
                    type: "INVALID"
                };

            }

            // 10. Handle previously rotated token
            if (oldToken.status === "ROTATED") {

                // Same request ID = possible legitimate retry
                if (
                    oldToken.rotationRequestIdHash === requestIdHash
                ) {

                    const replacement = await RefreshToken
                        .findOne({

                            _id: oldToken.replacedByTokenId,

                            sessionId: authSession._id,

                            userId: user._id

                        })
                        .select("+tokenHash")
                        .session(dbSession);

                    // Replacement must still be active
                    if (
                        !replacement ||
                        replacement.status !== "ACTIVE" ||
                        replacement.expiresAt <= now ||
                        replacement.tokenHash !== newTokenHash
                    ) {

                        return {
                            type: "STALE_RETRY"
                        };

                    }

                    // Return exactly the same refresh token.
                    // Do not rotate again.
                    return {

                        type: "SUCCESS",

                        refreshToken: newRawRefreshToken,

                        sessionId: authSession._id.toString(),

                        tokenUser: {
                            _id: user._id,
                            email: user.email,
                            role: user.role,
                            name: user.name,
                            mobileNumber: user.mobileNumber
                        },

                        user: {
                            id: user._id,
                            name: user.name,
                            email: user.email,
                            mobileNumber: user.mobileNumber,
                            age: user.age,
                            role: user.role
                        },

                        cookieMaxAgeMs: Math.max(
                            0,
                            authSession.idleExpiresAt.getTime() -
                            now.getTime()
                        )

                    };

                }

                // Different request ID = suspected reuse

                await AuthSession.updateOne(
                    {
                        _id: authSession._id,
                        revokedAt: null
                    },
                    {
                        $set: {
                            revokedAt: now,
                            revokeReason: "REFRESH_TOKEN_REUSE"
                        }
                    },
                    {
                        session: dbSession
                    }
                );

                await RefreshToken.updateMany(
                    {
                        sessionId: authSession._id,
                        status: "ACTIVE"
                    },
                    {
                        $set: {
                            status: "REVOKED"
                        }
                    },
                    {
                        session: dbSession
                    }
                );

                return {
                    type: "REUSE"
                };

            }

            // 11. Only ACTIVE tokens can rotate
            if (oldToken.status !== "ACTIVE") {

                return {
                    type: "INVALID"
                };

            }

            // 12. Calculate sliding idle expiry
            const newIdleExpiresAt = new Date(
                Math.min(
                    now.getTime() + REFRESH_IDLE_LIFETIME,

                    authSession.absoluteExpiresAt.getTime()
                )
            );

            // 13. Consume old token with conditional update
            const consumed = await RefreshToken.updateOne(
                {
                    _id: oldToken._id,

                    sessionId: authSession._id,

                    status: "ACTIVE",

                    expiresAt: {
                        $gt: now
                    }
                },
                {
                    $set: {

                        status: "ROTATED",

                        consumedAt: now,

                        replacedByTokenId: newRefreshTokenId,

                        rotationRequestIdHash: requestIdHash

                    }
                },
                {
                    session: dbSession
                }
            );

            if (consumed.modifiedCount !== 1) {

                throw new AppError(
                    "Refresh token could not be consumed",
                    409
                );

            }

            // 14. Update parent session
            const sessionUpdate = await AuthSession.updateOne(
                {
                    _id: authSession._id,

                    userId: user._id,

                    revokedAt: null,

                    idleExpiresAt: {
                        $gt: now
                    },

                    absoluteExpiresAt: {
                        $gt: now
                    }
                },
                {
                    $set: {

                        lastUsedAt: now,

                        idleExpiresAt: newIdleExpiresAt

                    }
                },
                {
                    session: dbSession
                }
            );

            if (sessionUpdate.matchedCount !== 1) {

                throw new AppError(
                    "Session is no longer active",
                    401
                );

            }

            // 15. Create replacement refresh token
            await RefreshToken.create(
                [
                    {
                        _id: newRefreshTokenId,

                        sessionId: authSession._id,

                        userId: user._id,

                        tokenHash: newTokenHash,

                        status: "ACTIVE",

                        // Preserve history until absolute expiry
                        expiresAt: authSession.absoluteExpiresAt,

                        consumedAt: null,

                        replacedByTokenId: null,

                        rotationRequestIdHash: null
                    }
                ],
                {
                    session: dbSession
                }
            );

            // 16. Return successful result
            return {

                type: "SUCCESS",

                refreshToken: newRawRefreshToken,

                sessionId: authSession._id.toString(),

                tokenUser: {
                    _id: user._id,
                    email: user.email,
                    role: user.role,
                    name: user.name,
                    mobileNumber: user.mobileNumber
                },

                user: {
                    id: user._id,
                    name: user.name,
                    email: user.email,
                    mobileNumber: user.mobileNumber,
                    age: user.age,
                    role: user.role
                },

                cookieMaxAgeMs:
                    newIdleExpiresAt.getTime() - now.getTime()

            };

        },
        {
            maxCommitTimeMS: 5000
        }
    );

    // 17. Handle outcomes AFTER transaction finishes

    if (outcome?.type === "REUSE") {

        throw new AppError(
            "Refresh token reuse detected. Please login again.",
            401
        );

    }

    if (outcome?.type === "STALE_RETRY") {

        throw new AppError(
            "Refresh operation is no longer recoverable. Please login again.",
            409
        );

    }

    if (outcome?.type !== "SUCCESS") {

        throw new AppError(
            "Invalid or expired refresh token",
            401
        );

    }

    // 18. Generate access token outside transaction
    const accessToken = generateAccessToken(
        outcome.tokenUser,
        outcome.sessionId
    );

    return {

        accessToken,

        refreshToken: outcome.refreshToken,

        cookieMaxAgeMs: outcome.cookieMaxAgeMs,

        user: outcome.user

    };

};


exports.Signup = async(name,email,password,age,role,mobileNumber)=>{
    
    const checkingExistance = await User.findOne({email
    })
        if(checkingExistance){
            throw new AppError("you already had an account please, LOGIN ",400);
            
        }

    const HashedPassword = await bcrypt.hash(password,10)
        
    const createUser = await User.create({
            name,
            email,
            password:HashedPassword,
            age,
            mobileNumber,
            role:"customer"
        })

    return createUser;

}

exports.Login = async (email, password, deviceMetadata = {}) => {

    const checkingExistance = await User.findOne({
        email
    });

    if (!checkingExistance) {

        throw new AppError(
            "Invalid email or password",
            401
        );

    }

    const isMatch = await bcrypt.compare(
        password,
        checkingExistance.password
    );

    if (!isMatch) {

        throw new AppError(
            "Invalid email or password",
            401
        );

    }

    console.log(
        "User logged in:",
        checkingExistance._id
    );

    // Create session and token pair
    const result = await createSession(
        checkingExistance,
        deviceMetadata
    );

    return result;

};

exports.revokeSessionByRefreshToken = async (
    rawRefreshToken
) => {
    if (
        typeof rawRefreshToken !== "string" ||
        !/^[a-f0-9]{64}$/i.test(rawRefreshToken)
    ) {
        return { revoked: false };
    }

    const tokenHash = hashToken(rawRefreshToken);

    return withTransaction(async (dbSession) => {
        const token = await RefreshToken.findOne({
            tokenHash,
        })
            .select("+tokenHash")
            .session(dbSession);

        if (!token) {
            return { revoked: false };
        }

        const now = new Date();

        const session = await AuthSession.findOne({
            _id: token.sessionId,
            userId: token.userId,
        }).session(dbSession);

        if (!session) {
            return { revoked: false };
        }

        await AuthSession.updateOne(
            {
                _id: session._id,
                revokedAt: null,
            },
            {
                $set: {
                    revokedAt: now,
                    revokeReason: "LOGOUT",
                },
            },
            {
                session: dbSession,
            }
        );

        await RefreshToken.updateMany(
            {
                sessionId: session._id,
                status: "ACTIVE",
            },
            {
                $set: {
                    status: "REVOKED",
                },
            },
            {
                session: dbSession,
            }
        );

        return { revoked: true };
    });
};

exports.forgotPassword = async(email)=>{
    const user = await User.findOne({email});
    if(!user){
        throw new AppError("If an account exists for this email, a reset OTP has been sent.",200)}
     // Generate 6 digit OTP
    const otp = crypto
        .randomInt(100000, 1000000)
        .toString();

    // Hash OTP before storing
    const otpHash = crypto
        .createHash("sha256")  // SHA-256 === some long hash or fixed-length hash.
        .update(otp)   // takes to hashing algorithm
        .digest("hex"); 

    user.passwordResetOtpHash = otpHash; // store in db

    user.passwordResetOtpExpires =
        new Date(Date.now() + 5 * 60 * 1000); // 5 is the time for expiration

    user.passwordResetOtpAttempts = 0; 

    user.passwordResetVerifiedUntil = null; //Clear old verification

    await user.save(); 
    
    await sendMail({
        to:email,
        subject:"Your OTP for forgot password request",
        text:`your MahaaFix password reset OTP is ${otp}. It is valid for 3 min 
        if this not requested by you please ignore it. Don't share otp we are not responsible for that !!! `,

        html:`
            <h2> Mahaafix Password Reset </h2>
            <p>Your password reset OTP is: <p>
            <h1>${otp} </h1>
            <p> This OTP is valid for <Strong> 3 minutes </strong> .</p>
            <p> If you did not request this, please ignore this email.</p>
        `
    })

    // Temporary for development
    console.log("PASSWORD RESET OTP:", otp);

    return {
        sent: true
    };
}

exports.verifyResetOTP = async(otp,email)=>{
    if(!otp){
        throw new AppError("otp not found",400);
    }
    if(!email){
        throw new AppError("email not found",400);
    }
    const currentTime = Date.now()

    const user = await User.findOne({email}) // checking for the user is really exist or not 
    if (!user) {
        throw new AppError("Invalid request", 400);
    }

    if(user.passwordResetOtpAttempts>=5 ){
        throw new AppError("your otp expired",400)
    }

    if(user.passwordResetOtpExpires<=currentTime){
        throw new AppError("your otp expired",400) 

    }

    const otpHash = crypto
        .createHash("sha256")
        .update(otp)
        .digest("hex");

    const isMatch = otpHash === user.passwordResetOtpHash;

    if(!isMatch){
        user.passwordResetOtpAttempts +=1
        await user.save()
        throw new AppError("Incorrect otp",400)
    }

    user.passwordResetVerifiedUntil =
        new Date(Date.now() + 10 * 60 * 1000);

    user.passwordResetOtpHash = null;
    user.passwordResetOtpExpires = null;
    user.passwordResetOtpAttempts = 0;

    await user.save();

    return {
        verified: true
    };
}

exports.password = async(password,email)=>{
    if(!password){
        throw new AppError("password not found try again",404)
    }
    if(!email){
        throw new AppError("email not found",400);
    }
    const checkingExistance = await User.findOne({email
    })
    if(!checkingExistance){
        throw new AppError("",400);
    }
    if(!checkingExistance.passwordResetVerifiedUntil||checkingExistance.passwordResetVerifiedUntil.getTime() <= Date.now()){
        throw new AppError(
            "OTP verification required or expired",
            400
        );
    }
    const HashedPassword = await bcrypt.hash(password,10)
        
    checkingExistance.password = HashedPassword
    
    checkingExistance.passwordResetVerifiedUntil = null

    await checkingExistance.save()

    return {
        updated:true
    }
}

exports.workerOnline = async(user)=>{
    if(!user.id||user.role!="worker"){
        throw new AppError("only logged in workers can update their presence",403)
    }
    const now = new Date()

    await User.findByIdAndUpdate(user.id,{
        $set: {
            isOnline: true,
            lastSeen:now,
            lastHeartbeat:now
        }
    },{
            runValidators: true
        })
    return{
        isOnline:true,
        lastHeartbeat:now
    }

}

exports.workerHeartbeat = async(user)=>{
    if(!user.id||user.role!="worker"){
        throw new AppError("only loggedin users can update the presence ",403)
    }
    const now = new Date()

    await User.findByIdAndUpdate(user.id,{
        $set:{
            isOnline:true,
            lastSeen:now,
            lastHeartbeat:now
        }
    },)
    return {
        isOnline:true
    }
}

exports.workerOffline=async(user)=>{
    if(!user.id||user.role!="worker"){
        throw new AppError("only loggedin users can update the presence ",403)
    }
    const now = new Date()

    await User.findByIdAndUpdate(user.id,{
        $set:{
            isOnline:false,
            lastSeen:now
        }
    })

    return {
        isOnline:false
    }
}



exports.getOnlineWorkers = async (user) => {
    if (!user?.id || user.role !== "admin") {
        throw new AppError(
            "Only admins can view online workers",
            403
        );
    }

    const workers = await User.find({
        role: "worker",
        isOnline: true,
        lastHeartbeat: {
            $gte: new Date(Date.now() - 60 * 1000)
        }
    })
        .select("_id name mobileNumber lastHeartbeat")
        .sort({ lastHeartbeat: -1 })
        .lean();

    return workers;
};