
const crypto = require("node:crypto");

const OutboxInbox = require("../../models/OutboxInbox");

const QUEUE_EVENT_JOB_NAME = "OUTBOX_EVENT";

function calculateRetryDelayMs(
    attempt,
    {
        baseDelayMs = 1000,
        maxDelayMs = 60_000,
        random = Math.random,
    } = {}
) {
    if (!Number.isInteger(attempt) || attempt < 1) {
        throw new TypeError("attempt must be a positive integer");
    }

    if (
        !Number.isFinite(baseDelayMs) ||
        baseDelayMs <= 0 ||
        !Number.isFinite(maxDelayMs) ||
        maxDelayMs <= 0
    ) {
        throw new TypeError("Retry delays must be positive numbers");
    }

    const randomValue = random();

    if (
        !Number.isFinite(randomValue) ||
        randomValue < 0 ||
        randomValue > 1
    ) {
        throw new RangeError("random must return a number between 0 and 1");
    }

    const exponentialDelay = Math.min(
        maxDelayMs,
        baseDelayMs * (2 ** Math.min(attempt - 1, 30))
    );

    return Math.floor(exponentialDelay * (0.5 + randomValue * 0.5));
}

function getSafeErrorCode(error) {
    if (typeof error?.code === "string") {
        return error.code.slice(0, 120);
    }

    if (typeof error?.name === "string") {
        return error.name.slice(0, 120);
    }

    return "OUTBOX_PUBLISH_FAILED";
}

function createOutboxRelay({
    OutBox,
    InboxModel = OutboxInbox,
    eventQueue,

    instanceId = `outbox-relay-${process.pid}`,

    leaseMs = 30_000,
    maxAttempts = 8,

    // A published event gets this long to create an Inbox receipt.
    receiptTimeoutMs = 60_000,
    reconciliationBatchSize = 100,

    baseRetryDelayMs = 1000,
    maxRetryDelayMs = 60_000,

    now = () => new Date(),
    random = Math.random,
    logger = console,
}) {
    if (
        !OutBox ||
        typeof OutBox.findOneAndUpdate !== "function" ||
        typeof OutBox.updateOne !== "function" ||
        typeof OutBox.updateMany !== "function" ||
        typeof OutBox.find !== "function"
    ) {
        throw new TypeError("OutBox must provide the required Mongoose methods");
    }

    if (
        !InboxModel ||
        typeof InboxModel.exists !== "function"
    ) {
        throw new TypeError("InboxModel.exists must be a function");
    }

    if (
        !eventQueue ||
        typeof eventQueue.add !== "function"
    ) {
        throw new TypeError("eventQueue.add must be a function");
    }

    if (
        !Number.isFinite(leaseMs) ||
        leaseMs <= 0 ||
        !Number.isInteger(maxAttempts) ||
        maxAttempts < 1 ||
        !Number.isFinite(receiptTimeoutMs) ||
        receiptTimeoutMs <= 0 ||
        !Number.isInteger(reconciliationBatchSize) ||
        reconciliationBatchSize < 1
    ) {
        throw new TypeError("Invalid relay or reconciliation configuration");
    }

    function createClaimToken(prefix = "relay") {
        return `${instanceId}-${prefix}-${crypto.randomUUID()}`;
    }

    async function recoverExhaustedClaims() {
        const currentTime = now();

        const staleBefore = new Date(
            currentTime.getTime() - leaseMs
        );

        const result = await OutBox.updateMany(
            {
                status: "PROCESSING",
                lockedAt: { $lte: staleBefore },
                attempts: { $gte: maxAttempts },
            },
            {
                $set: {
                    status: "FAILED",
                    lockedAt: null,
                    lockedBy: null,
                    lastError: "RELAY_LEASE_EXPIRED_MAX_ATTEMPTS",
                },
            }
        );

        return result.modifiedCount ?? 0;
    }

    async function claimNextEvent() {
        const currentTime = now();

        const staleBefore = new Date(
            currentTime.getTime() - leaseMs
        );

        await recoverExhaustedClaims();

        const claimToken = createClaimToken();

        const event = await OutBox.findOneAndUpdate(
            {
                $or: [
                    {
                        status: { $in: ["PENDING", "FAILED"] },
                        availableAt: { $lte: currentTime },
                        attempts: { $lt: maxAttempts },
                    },
                    {
                        status: "PROCESSING",
                        lockedAt: { $lte: staleBefore },
                        attempts: { $lt: maxAttempts },
                    },
                ],
            },
            {
                $set: {
                    status: "PROCESSING",
                    lockedAt: currentTime,
                    lockedBy: claimToken,
                },
                $inc: {
                    attempts: 1,
                    dispatchGeneration: 1,
                },
            },
            {
                returnDocument: "after",
                sort: {
                    availableAt: 1,
                    createdAt: 1,
                },
            }
        );

        if (!event) {
            return null;
        }

        return {
            event,
            claimToken,
        };
    }

    async function recordPublishFailure(event, claimToken, error) {
        const exhausted = event.attempts >= maxAttempts;

        const retryDelayMs = exhausted
            ? 0
            : calculateRetryDelayMs(event.attempts, {
                baseDelayMs: baseRetryDelayMs,
                maxDelayMs: maxRetryDelayMs,
                random,
            });

        const retryAt = new Date(
            now().getTime() + retryDelayMs
        );

        const result = await OutBox.updateOne(
            {
                _id: event._id,
                status: "PROCESSING",
                lockedBy: claimToken,
            },
            {
                $set: {
                    status: exhausted ? "FAILED" : "PENDING",
                    availableAt: retryAt,
                    lockedAt: null,
                    lockedBy: null,
                    lastError: getSafeErrorCode(error),
                },
            }
        );

        if (!result.matchedCount) {
            logger.warn(
                "[OutboxRelay] Failure update lost claim ownership",
                { outboxId: String(event._id) }
            );
        }

        return {
            exhausted,
            retryDelayMs,
            claimLost: !result.matchedCount,
        };
    }

    // Shared publishing path for normal dispatch and reconciliation.
    async function publishClaimedEvent(event, claimToken) {
        const outboxId = String(event._id);
        const dispatchGeneration = event.dispatchGeneration;

        if (
            !Number.isInteger(dispatchGeneration) ||
            dispatchGeneration < 1
        ) {
            throw new Error(
                "Claimed event has an invalid dispatchGeneration"
            );
        }

        try {
            await eventQueue.add(
                QUEUE_EVENT_JOB_NAME,
                {
                    outboxId,
                    eventType: event.eventType,
                    aggregateType: event.aggregateType,
                    aggregateId: String(event.aggregateId),
                    dispatchGeneration,
                },
                {
                    // Every generation has a distinct BullMQ identity.
                    jobId: `outbox-${outboxId}-g${dispatchGeneration}`,
                }
            );
        } catch (error) {
            const failure = await recordPublishFailure(
                event,
                claimToken,
                error
            );

            logger.error(
                "[OutboxRelay] Queue publication failed",
                {
                    outboxId,
                    dispatchGeneration,
                    eventType: event.eventType,
                    errorCode: getSafeErrorCode(error),
                    exhausted: failure.exhausted,
                }
            );

            if (failure.claimLost) {
                return {
                    state: "publish-claim-lost",
                    outboxId,
                    dispatchGeneration,
                };
            }

            return {
                state: failure.exhausted ? "failed" : "retry-scheduled",
                outboxId,
                dispatchGeneration,
                retryDelayMs: failure.retryDelayMs,
            };
        }

        const result = await OutBox.updateOne(
            {
                _id: event._id,
                status: "PROCESSING",
                lockedBy: claimToken,
            },
            {
                $set: {
                    status: "PUBLISHED",
                    publishedAt: now(),
                    lockedAt: null,
                    lockedBy: null,
                    lastError: null,
                    reconciliationExhaustedAt: null,
                },
            }
        );

        if (!result.matchedCount) {
            logger.warn(
                "[OutboxRelay] Published event, but claim ownership was lost",
                { outboxId, dispatchGeneration }
            );

            return {
                state: "published-claim-lost",
                outboxId,
                dispatchGeneration,
            };
        }

        return {
            state: "published",
            outboxId,
            dispatchGeneration,
            eventType: event.eventType,
        };
    }

    async function relayOne() {
        const claim = await claimNextEvent();

        if (!claim) {
            return { state: "idle" };
        }

        return publishClaimedEvent(
            claim.event,
            claim.claimToken
        );
    }

    // Find old PUBLISHED events whose durable Inbox receipt
    // has not yet been observed.
    async function reconcilePublishedWithoutInbox() {
        const currentTime = now();

        const receiptDeadline = new Date(
            currentTime.getTime() - receiptTimeoutMs
        );

        const candidates = await OutBox.find({
            status: "PUBLISHED",
            inboxReceivedAt: null,
            reconciliationExhaustedAt: null,
            publishedAt: { $lte: receiptDeadline },
        })
            .sort({
                publishedAt: 1,
                createdAt: 1,
                _id: 1,
            })
            .limit(reconciliationBatchSize)
            .lean();

        const summary = {
            scanned: candidates.length,
            receiptConfirmed: 0,
            redispatched: 0,
            retryScheduled: 0,
            exhausted: 0,
            skipped: 0,
            claimLost: 0,
        };

        for (const candidate of candidates) {
            const receiptKey = {
                outboxId: candidate._id,
            };

            // First check: the event may already have a receipt.
            const existingReceipt = await InboxModel.exists(receiptKey);

            if (existingReceipt) {
                const confirmation = await OutBox.updateOne(
                    {
                        _id: candidate._id,
                        status: "PUBLISHED",
                        inboxReceivedAt: null,
                    },
                    {
                        $set: {
                            inboxReceivedAt: now(),
                        },
                    }
                );

                if (confirmation.matchedCount) {
                    summary.receiptConfirmed += 1;
                } else {
                    summary.skipped += 1;
                }

                continue;
            }

            // Do not dispatch automatically forever.
            if (candidate.attempts >= maxAttempts) {
                const exhausted = await OutBox.updateOne(
                    {
                        _id: candidate._id,
                        status: "PUBLISHED",
                        inboxReceivedAt: null,
                        reconciliationExhaustedAt: null,
                        publishedAt: { $lte: receiptDeadline },
                        attempts: { $gte: maxAttempts },
                    },
                    {
                        $set: {
                            reconciliationExhaustedAt: now(),
                            lastError:
                                "INBOX_RECEIPT_NOT_CONFIRMED_MAX_ATTEMPTS",
                        },
                    }
                );

                if (exhausted.matchedCount) {
                    summary.exhausted += 1;
                } else {
                    summary.skipped += 1;
                }

                continue;
            }

            // Atomically acquire the published event for redispatch.
            const claimToken = createClaimToken("reconcile");

            const claimedEvent = await OutBox.findOneAndUpdate(
                {
                    _id: candidate._id,
                    status: "PUBLISHED",
                    inboxReceivedAt: null,
                    reconciliationExhaustedAt: null,
                    publishedAt: { $lte: receiptDeadline },
                    attempts: { $lt: maxAttempts },
                },
                {
                    $set: {
                        status: "PROCESSING",
                        lockedAt: currentTime,
                        lockedBy: claimToken,
                    },
                    $inc: {
                        attempts: 1,
                        dispatchGeneration: 1,
                    },
                },
                {
                    returnDocument: "after",
                }
            );

            if (!claimedEvent) {
                summary.skipped += 1;
                continue;
            }

            // Second check: a consumer may have created the receipt
            // between the first check and our atomic claim.
            const receiptAfterClaim = await InboxModel.exists(receiptKey);

            if (receiptAfterClaim) {
                const release = await OutBox.updateOne(
                    {
                        _id: claimedEvent._id,
                        status: "PROCESSING",
                        lockedBy: claimToken,
                    },
                    {
                        $set: {
                            status: "PUBLISHED",
                            inboxReceivedAt: now(),
                            lockedAt: null,
                            lockedBy: null,
                        },
                    }
                );

                if (release.matchedCount) {
                    summary.receiptConfirmed += 1;
                } else {
                    summary.claimLost += 1;
                }

                continue;
            }

            // A missing receipt is now safe to redispatch.
            const result = await publishClaimedEvent(
                claimedEvent,
                claimToken
            );

            switch (result.state) {
                case "published":
                    summary.redispatched += 1;
                    break;

                case "retry-scheduled":
                    summary.retryScheduled += 1;
                    break;

                case "failed":
                    summary.exhausted += 1;
                    break;

                case "published-claim-lost":
                case "publish-claim-lost":
                    summary.claimLost += 1;
                    break;

                default:
                    summary.skipped += 1;
            }
        }

        return summary;
    }

    return {
        claimNextEvent,
        recoverExhaustedClaims,
        relayOne,
        reconcilePublishedWithoutInbox,
    };
}

module.exports = {
    QUEUE_EVENT_JOB_NAME,
    calculateRetryDelayMs,
    createOutboxRelay,
};
