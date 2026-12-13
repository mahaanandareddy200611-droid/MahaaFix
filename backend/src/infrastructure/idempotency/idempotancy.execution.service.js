const Idempotancy = require("./idempotancy.model");
const AppError = require("../../utils/AppError");
const { withTransaction } = require("../transactions/transaction");

const IDEMPOTENCY_TTL_MS = 48 * 60 * 60 * 1000;

class IdempotencyRace extends Error {
  constructor() {
    super("IDEMPOTENCY_RACE");
    this.name = "IdempotencyRace";
  }
}

const buildExpiration = () => {
  return new Date(Date.now() + IDEMPOTENCY_TTL_MS);
};

/*
 * Logical request identity.
 *
 * Must match the compound unique index.
 */
const getIdentity = ({
  userId,
  endPoint,
  idempotancyKey,
}) => ({
  userId,
  endPoint,
  idempotancyKey,
});

/*
 * Read an existing committed request.
 */
const getExistingRequest = async (identity) => {
  return Idempotancy.findOne(identity).lean();
};

/*
 * Retry winner lookup after duplicate-key race.
 */
const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

const findWinner = async (identity) => {
  for (const delay of [10, 25, 50, 100, 200]) {
    const winner = await getExistingRequest(identity);

    if (winner) {
      return winner;
    }

    await sleep(delay);
  }

  return getExistingRequest(identity);
};

/*
 * Validate and replay saved response.
 */
const replayExisting = (record, requestHash) => {

  if (record.requestHash !== requestHash) {
    throw new AppError(
      "Idempotency-Key has already been used with a different request",
      409
    );
  }

  if (record.status !== "COMPLETED") {
    throw new AppError(
      "An existing request has an unresolved or legacy state",
      409
    );
  }

  if (
    !Number.isInteger(record.responseStatus) ||
    record.responseStatus < 100 ||
    record.responseStatus > 599 ||
    record.responseBody === undefined
  ) {
    throw new AppError(
      "Idempotency record has an invalid saved response",
      500
    );
  }

  return {
    replayed: true,
    statusCode: record.responseStatus,
    body: record.responseBody,
    resourceId: record.resourceId,
  };
};

/*
 * Main idempotency executor.
 */
const executeIdempotent = async ({
  idempotancy,
  operation,
}) => {

  const {
    userId,
    endPoint,
    idempotancyKey,
    requestHash,
  } = idempotancy;

  if (
    !userId ||
    !endPoint ||
    !idempotancyKey ||
    !requestHash ||
    typeof operation !== "function"
  ) {
    throw new AppError(
      "Invalid idempotency configuration",
      400
    );
  }

  const identity = getIdentity({
    userId,
    endPoint,
    idempotancyKey,
  });

  /*
   * STEP 1: Check previously committed request.
   *
   * This is an optimization for completed requests.
   * The unique index remains responsible for concurrency.
   */

  const existing = await getExistingRequest(identity);

  if (existing) {
    return replayExisting(existing, requestHash);
  }

  /*
   * STEP 2: Start the transaction.
   *
   * Idempotency record, business operation,
   * and outbox must share this transaction.
   */

  try {

    return await withTransaction(async (session) => {

      let record;

      /*
       * STEP 2A: Insert idempotency record.
       * No execution token.
       * No separate reservation.
       */

      try {

        [record] = await Idempotancy.create(
          [
            {
              ...identity,
              requestHash,
              status: "IN_PROGRESS",
              expiresAt: buildExpiration(),
            },
          ],
          {
            session,
          }
        );

      } catch (error) {

        /*
         * The compound unique index detected
         * another request with the same identity.
         */

        if (
          error.code === 11000 &&
          (
            !error.keyPattern ||
            (
              error.keyPattern.userId === 1 &&
              error.keyPattern.endPoint === 1 &&
              error.keyPattern.idempotancyKey === 1
            )
          )
        ) {
          throw new IdempotencyRace();
        }

        throw error;
      }

      /*
       * STEP 2B: Execute business operation.
       *
       * The operation MUST use this same session.
       */

      const result = await operation(session);

      /*
       * STEP 2C: Validate response.
       */

      if (
        !result ||
        !Number.isInteger(result.statusCode) ||
        result.statusCode < 100 ||
        result.statusCode > 599 ||
        !Object.prototype.hasOwnProperty.call(result, "body") ||
        result.body === undefined
      ) {
        throw new AppError(
          "Invalid idempotent operation response",
          500
        );
      }

      /*
       * STEP 2D: Complete idempotency record.
       * Still inside the SAME transaction.
       */
      const responseBody = JSON.parse(
        JSON.stringify(result.body)
      );
      const updateFields = {
        completedAt:Date.now(),
        status: "COMPLETED",
        responseStatus: result.statusCode,
        responseBody,
      };

      if (result.resourceId !== undefined) {
        updateFields.resourceId = String(result.resourceId);
      }

      const completed = await Idempotancy.findOneAndUpdate(
        {
          _id: record._id,
          status: "IN_PROGRESS",
        },
        {
          $set: updateFields,

        },
        {
          returnDocument: "after",
          runValidators:true,
          session,
        }
      );

      if (!completed) {
        throw new AppError(
          "Failed to complete idempotency record",
          500
        );
      }

      /*
       * STEP 2E: Return result.
       * Transaction commits after callback succeeds.
       */

      return {
        replayed: false,
        statusCode: result.statusCode,
        body: result.body,
        resourceId: result.resourceId,
      };

    });

  } catch (error) {

    /*
     * STEP 3: Resolve concurrent request race.
     *
     * The failed transaction has been aborted.
     * Now read the committed winning record.
     */

    if (!(error instanceof IdempotencyRace)) {
      throw error;
    }

    const winner = await findWinner(identity);

    if (!winner) {
      throw new AppError(
        "Unable to resolve idempotency race. Retry using the same key.",
        503
      );
    }

    /*
     * Different payload with the same key = 409.
     */

    if (winner.requestHash !== requestHash) {
      throw new AppError(
        "Idempotency-Key has already been used with a different request",
        409
      );
    }

    /*
     * Same payload = replay winner's response.
     */

    if (winner.status === "COMPLETED") {
      return replayExisting(winner, requestHash);
    }

    /*
     * A committed IN_PROGRESS record should not
     * be created by the new Design A.
     * This indicates a legacy or inconsistent record.
     */

    throw new AppError(
      "Existing idempotency request is not completed",
      409
    );
  }
};

module.exports = executeIdempotent;