const mongoose = require("mongoose");

const withTransaction = async (
    operation,
    transactionOptions = {} // new
) => {
    const session = await mongoose.startSession();

    try {
        return await session.withTransaction(
            async (session) => operation(session),
            {
                readPreference: "primary",// new things
                writeConcern: {
                    w: "majority"
                },
                ...transactionOptions
            }
        );
    } finally {
        await session.endSession();
    }
};

module.exports = {
    withTransaction
};