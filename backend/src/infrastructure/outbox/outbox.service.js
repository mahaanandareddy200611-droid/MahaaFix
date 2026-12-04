
const OutBox = require("../../models/OutBox");

const {
    assertSupportedOutboxEventType,
} = require("./outbox-event.types");

const createOutboxEvent = async ({
    session,
    eventType,
    aggregateType,
    aggregateId,
    payload,
}) => {
    // A session alone does not prove that a transaction is active.
    if (
        !session ||
        typeof session.inTransaction !== "function" ||
        !session.inTransaction()
    ) {
        throw new Error(
            "Outbox event requires an active MongoDB transaction"
        );
    }

    // Validate at the producer boundary.
    // The consumer will independently validate again.
    assertSupportedOutboxEventType(eventType);

    if (
        typeof aggregateType !== "string" ||
        aggregateType.trim().length === 0
    ) {
        throw new TypeError(
            "A non-empty aggregateType is required"
        );
    }

    if (
        aggregateId === null ||
        aggregateId === undefined ||
        String(aggregateId).trim().length === 0
    ) {
        throw new TypeError(
            "A non-empty aggregateId is required"
        );
    }

    if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload) ||
        Object.prototype.toString.call(payload) !== "[object Object]"
    ) {
        throw new TypeError(
            "Outbox payload must be an object"
        );
    }

    const [event] = await OutBox.create(
        [
            {
                eventType,
                aggregateType: aggregateType.trim(),
                aggregateId: String(aggregateId).trim(),
                payload,
                status: "PENDING",
                availableAt: new Date(),
            },
        ],
        {
            session,
        }
    );

    return event;
};

module.exports = createOutboxEvent;
