const {
    eventQueue,
    EVENT_QUEUE_NAME
} = require("../infrastructure/queue/mahaafix.queue");


async function run() {

    try {

        await eventQueue.waitUntilReady();

        const job = await eventQueue.add(
            "QUEUE_RETRY_TEST",

            {
                message: "Testing BullMQ retries",
                failuresBeforeSuccess: 2
            },

            {
                jobId: `retry-${Date.now()}`,

                attempts: 3,

                backoff: {
                    type: "fixed",
                    delay: 1000
                },

                // Retain this job so we can inspect it.
                removeOnComplete: false,
                removeOnFail: false
            }
        );

        console.log("Retry test submitted successfully");

        console.log("Queue:", EVENT_QUEUE_NAME);

        console.log("Job ID:", job.id);

    } catch (error) {

        console.error(
            "Retry test submission failed:",
            error.message
        );

        process.exitCode = 1;

    } finally {

        await eventQueue.close();
    }
}


run();