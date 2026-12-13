const User = require("../../models/user")
const asyncHandler = require("../../middleware/asyncHandler");
const authservice = require("../Auth/Auth.Service");



const REFRESH_COOKIE_NAME = "mahaafix_refresh";

const REFRESH_COOKIE_PATH = "/api/v1/auth";

const COOKIE_SAME_SITE =
    process.env.REFRESH_COOKIE_SAME_SITE || "lax";

const refreshCookieOptions = (maxAge) => ({
    httpOnly: true,

    secure:
        process.env.NODE_ENV === "production" ||
        COOKIE_SAME_SITE === "none",

    sameSite: COOKIE_SAME_SITE,

    path: REFRESH_COOKIE_PATH,

    ...(maxAge !== undefined ? { maxAge } : {}),
});

// const bcrypt = require("bcryptjs")
// const AppError = require("../../utils/AppError")

//                                   |------------------------------------------|
//                                               from here Sign up
//                                   |------------------------------------------|
exports.Signup = asyncHandler(async(req,res)=>{
        const {name,email,password,age,role,mobileNumber} =req.body //defining them at here to validate

        const data =await authservice.Signup(name,email,password,age,role,mobileNumber)
        
        
        console.log("New user created")
        return res.status(201).json({
            success:true,
            message:" you had created an account",
            data:{
                id:data._id,
                email:data.email,
                name:data.name,
                mobileNumber:data.mobileNumber,
                age:data.age,
                role:data.role
            }
            
        })

    })
//                           |------------------------------------------------------|
//                                            Login from here 
//                           |------------------------------------------------------|

exports.Login = asyncHandler(async (req, res) => {

    const { email, password } = req.body;

    // 1. Collect device information
    const deviceMetadata = {

        deviceName:
            req.get("x-device-name") || "Unknown device",

        userAgent:
            req.get("user-agent") || "Unknown",

        ipAddress:
            req.ip || "Unknown"

    };

    // 2. Call authentication service
    const result = await authservice.Login(
        email,
        password,
        deviceMetadata
    );

    // 3. Store refresh token in HTTP-only cookie
    res.cookie(
    REFRESH_COOKIE_NAME,
    result.refreshToken,
    refreshCookieOptions(result.cookieMaxAgeMs)
);


    // 4. Prevent caching authentication response
    res.set("Cache-Control", "no-store");

    // 5. Return access token and user information
    return res.status(200).json({

        success: true,

        message: "Login Successful",

        accessToken: result.accessToken,

        // Keep temporarily for frontend compatibility
        token: result.accessToken,

        user: result.user

    });

});


exports.refreshTokenController = asyncHandler(
    async (req, res) => {

        const rawRefreshToken =
            req.cookies?.[REFRESH_COOKIE_NAME];

        const requestId =
            req.get("X-Refresh-Request-Id");

        let result;

        try {

            result = await authservice.refreshSession(
                rawRefreshToken,
                requestId
            );

        } catch (error) {

            // Clear cookie only for authentication rejection.
            // Do not clear it for an uncertain/stale 409 retry.
            if (error.statusCode === 401) {

                res.clearCookie(
                    REFRESH_COOKIE_NAME,
                    refreshCookieOptions()
                );

            }

            throw error;

        }

        // Replace old cookie with new refresh token
        res.cookie(
            REFRESH_COOKIE_NAME,
            result.refreshToken,
            refreshCookieOptions(result.cookieMaxAgeMs)
        );

        res.set("Cache-Control", "no-store");

        return res.status(200).json({

            success: true,

            message: "Token refreshed successfully",

            accessToken: result.accessToken,

            user: result.user

        });

    }
);

exports.Logout = asyncHandler(async (req, res) => {
    const rawRefreshToken =
        req.cookies?.[REFRESH_COOKIE_NAME];

    try {
        if (rawRefreshToken) {
            await authservice.revokeSessionByRefreshToken(
                rawRefreshToken
            );
        }
    } finally {
        // Cookie is cleared using the same path and attributes.
        res.clearCookie(
            REFRESH_COOKIE_NAME,
            refreshCookieOptions()
        );
    }

    res.set("Cache-Control", "no-store");

    return res.status(200).json({
        success: true,
        message: "Logged out successfully",
    });
});

exports.forgotPassword = asyncHandler(async(req,res)=>{
    const {email} = req.body
    const find =await authservice.forgotPassword(email)

    return res.status(200).json({
        success:true,
        message:"otp-sent",
        data:find
    })
})
exports.verifyResetOtp = asyncHandler(async(req,res)=>{
    const {otp,email} = req.body
    await authservice.verifyResetOTP(otp,email)
    return res.status(200).json({
        success:true,
        message:"otp veified , successful"
    })
})

exports.newPassword = asyncHandler(async(req,res)=>{
    const {password,email} = req.body
    await authservice.password(password,email)
    return res.status(200).json({
        success:true,
        message:"password changed"
    })
})

exports.workerOnline = asyncHandler(async(req,res)=>{

    await authservice.workerOnline(req.user)
    return res.status(200).json({
        success:true,
        isOnline:true,
        message:"Now, you are online "
    })
})

exports.workerHeartbeat = asyncHandler(async(req,res)=>{
    const worker = await authservice.workerHeartbeat(req.user)
    return res.status(200).json({
        success:true,
        message:"heartbeat recived",
        data:worker
    })

})

exports.workerOffline = asyncHandler(async(req,res)=>{

    await authservice.workerOffline(req.user)

    return res.status(200).json({
        success:true,
        message:"now you are offline, you never get new jobs in this state"
    })
})
exports.getOnlineWorkers = asyncHandler(
    async (req, res) => {
        const workers = await authservice.getOnlineWorkers(
            req.user
        );

        return res.status(200).json({
            success: true,
            message: "Online workers fetched successfully",
            data: workers
        });
    }
);