const mongoose = require("mongoose");

const withTransaction = async (operation) => {
    const session = await mongoose.startSession();

    try {
        return await withTransaction(async (session) => {

  const { record } = await checkAndCreate({
    actorId,
    operation,
    idempotencyKey,
    requestHash,
    session,
  });

  // Must use the same session.
  const job = await createJob({
    data,
    session,
  });

  // Must use the same session.
  await createOutboxEvent({
    job,
    session,
  });

  const result = {
    statusCode: 201,
    body: {
      jobId: job._id,
    },
    resourceId: job._id,
  };

  await complete({
    recordId: record._id,
    responseStatus: result.statusCode,
    responseBody: result.body,
    resourceId: job._id,
    session,
  });

  return result;
});

    } finally {
        await session.endSession();
    }
};

module.exports = {
    withTransaction
};