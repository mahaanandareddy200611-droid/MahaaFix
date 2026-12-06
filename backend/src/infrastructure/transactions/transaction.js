const mongoose = require("mongoose");

const withTransaction = async (operation) => {

    const session = await mongoose.startSession();

    try {

        return await session.withTransaction(async (session) => {

            return await operation(session);

        });

    } finally {

        await session.endSession();

    }
};

module.exports = {
    withTransaction,
};