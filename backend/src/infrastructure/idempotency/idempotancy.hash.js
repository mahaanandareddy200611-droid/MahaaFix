
const crypto = require("crypto");

/**
 * Normalize request data so object key order
 * does not affect the request hash.
 */
function normalize(value) {

  if (value === null) {
    return null;
  }

  // Dates must have a consistent representation.
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TypeError("Invalid Date");
    }

    return value.toISOString();
  }

  // MongoDB ObjectId -> consistent string.
  if (
    value._bsontype === "ObjectId" &&
    typeof value.toHexString === "function"
  ) {
    return value.toHexString();
  }

  // Preserve array order.
  if (Array.isArray(value)) {
    return value.map(normalize);
  }

  // Sort object keys recursively.
  if (typeof value === "object") {

    const prototype = Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      throw new TypeError("Unsupported request object");
    }

    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [
          key,
          normalize(value[key])
        ])
    );
  }

  // Reject values that JSON.stringify handles ambiguously.
  if (
    typeof value === "number" &&
    !Number.isFinite(value)
  ) {
    throw new TypeError("Invalid number");
  }

  if (
    ["undefined", "function", "symbol", "bigint"]
      .includes(typeof value)
  ) {
    throw new TypeError("Unsupported request value");
  }

  return value;
}

/**
 * Create SHA-256 request fingerprint.
 *
 * Pass validated request data whenever available.
 */
function createRequestHash(req, operation, validatedData = {}) {

  const has = key =>
    Object.prototype.hasOwnProperty.call(validatedData, key);

  const payload = {

    method: req.method.toUpperCase(),

    operation,

    params: has("params")
      ? validatedData.params
      : (req.params ?? {}),

    query: has("query")
      ? validatedData.query
      : (req.query ?? {}),

    body: has("body")
      ? validatedData.body
      : (req.body === undefined ? {} : req.body),

  };

  const normalizedPayload = normalize(payload);

  return crypto
    .createHash("sha256")
    .update(JSON.stringify(normalizedPayload), "utf8")
    .digest("hex");
}

module.exports = {
  createRequestHash,
};
