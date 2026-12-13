import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export class WorkerAuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerAuthenticationError";
  }
}

export interface WorkerCredentialProvider {
  /** Return the active secret for a known, enabled worker; otherwise undefined. */
  getActiveSecret(workerId: string): Promise<string | undefined>;
}

export interface WorkerNonceStore {
  /**
   * Atomically insert (workerId, nonce) with its expiry.
   * Return false when that pair already exists. Implementations must enforce
   * uniqueness durably (for example, a PostgreSQL unique constraint).
   */
  consumeNonce(input: {
    workerId: string;
    nonce: string;
    expiresAt: string;
  }): Promise<boolean>;
}

export interface WorkerAuthenticationInput {
  workerId: string;
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  signature: string;
  rawBody: Uint8Array;
}

export interface VerifiedWorkerRequest {
  workerId: string;
  nonce: string;
  timestamp: number;
  bodySha256: string;
  /** Expiry calculated from server receipt time, not the signed request timestamp. */
  nonceExpiresAt: string;
}

export interface WorkerAuthenticationOptions {
  credentials: WorkerCredentialProvider;
  nonces: WorkerNonceStore;
  now?: () => number | Promise<number>;
  maxClockSkewSeconds?: number;
  maxBodyBytes?: number;
}

/**
 * Authenticate a worker request over its exact raw bytes.
 *
 * Signature format: v1=<lowercase-or-uppercase 64-character hex HMAC>.
 * The nonce must be consumed atomically only after the signature is verified.
 * A durable WorkerNonceStore is required in production; in-memory stores are
 * suitable only for unit tests.
 */
export async function verifyWorkerRequest(
  input: WorkerAuthenticationInput,
  options: Pick<WorkerAuthenticationOptions, "credentials" | "now" | "maxClockSkewSeconds" | "maxBodyBytes">
): Promise<VerifiedWorkerRequest> {
  validateInput(input);
  if (!options || !options.credentials) {
    throw new TypeError("Worker credential provider is required");
  }

  const maxClockSkewSeconds = options.maxClockSkewSeconds ?? 300;
  const maxBodyBytes = options.maxBodyBytes ?? 5 * 1024 * 1024;
  if (!Number.isSafeInteger(maxClockSkewSeconds) || maxClockSkewSeconds < 1 || maxClockSkewSeconds > 3600) {
    throw new TypeError("maxClockSkewSeconds must be between 1 and 3600");
  }
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > 10 * 1024 * 1024) {
    throw new TypeError("maxBodyBytes must be between 1 and 10485760");
  }
  if (input.rawBody.byteLength > maxBodyBytes) {
    throw new RangeError("Worker request body exceeds the configured limit");
  }

  const timestamp = Number(input.timestamp);

  const secret = await options.credentials.getActiveSecret(input.workerId);
  if (typeof secret !== "string" || secret.length < 32) {
    throw new WorkerAuthenticationError("Worker is unknown, disabled or has an invalid credential");
  }

  const body = Buffer.from(input.rawBody);
  const bodyDigest = createHash("sha256").update(body).digest("hex");
  const canonical = [
    "UCI-WORKER-V1",
    input.method,
    input.path,
    input.timestamp,
    input.nonce,
    bodyDigest
  ].join("\n");
  const expected = createHmac("sha256", secret).update(canonical, "utf8").digest();
  const supplied = Buffer.from(input.signature.slice(3), "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new WorkerAuthenticationError("Worker request signature verification failed");
  }

  // Only consult the authoritative clock after the HMAC is valid. In the
  // heartbeat path this avoids spending a PostgreSQL connection on unauthenticated
  // requests while preserving the database clock as the replay-window authority.
  const nowMs = await (options.now ?? Date.now)();
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new TypeError("Worker authentication clock must return epoch milliseconds");
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - timestamp) > maxClockSkewSeconds) {
    throw new WorkerAuthenticationError("Worker request timestamp is outside the accepted clock window");
  }

  return {
    workerId: input.workerId,
    nonce: input.nonce,
    timestamp,
    bodySha256: bodyDigest,
    nonceExpiresAt: new Date((nowSeconds + maxClockSkewSeconds) * 1000).toISOString()
  };
}

/**
 * Backwards-compatible authenticate-and-consume helper. In an artifact
 * ingress, prefer verifyWorkerRequest followed by a transaction that consumes
 * the nonce together with the artifact and terminal job transition.
 */
export async function authenticateWorkerRequest(
  input: WorkerAuthenticationInput,
  options: WorkerAuthenticationOptions
): Promise<VerifiedWorkerRequest> {
  if (!options || !options.nonces) {
    throw new TypeError("Worker nonce store is required");
  }
  const verified = await verifyWorkerRequest(input, options);
  const consumed = await options.nonces.consumeNonce({
    workerId: verified.workerId,
    nonce: verified.nonce,
    expiresAt: verified.nonceExpiresAt
  });
  if (!consumed) throw new Error("Worker request nonce has already been used");
  return verified;
}

/** Build the exact canonical request string used by workers and tests. */
export function buildWorkerRequestCanonical(input: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  rawBody: Uint8Array;
}): string {
  validateCanonicalFields(input);
  const bodyDigest = createHash("sha256").update(Buffer.from(input.rawBody)).digest("hex");
  return [
    "UCI-WORKER-V1",
    input.method,
    input.path,
    input.timestamp,
    input.nonce,
    bodyDigest
  ].join("\n");
}

function validateInput(input: WorkerAuthenticationInput): void {
  if (!input || typeof input !== "object") throw new TypeError("Worker request is required");
  if (typeof input.workerId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(input.workerId)) {
    throw new TypeError("Worker ID is malformed");
  }
  validateCanonicalFields(input);
  if (typeof input.signature !== "string" ||
      !/^v1=[a-f0-9]{64}$/i.test(input.signature)) {
    throw new TypeError("Worker signature header is malformed");
  }
  if (!(input.rawBody instanceof Uint8Array)) {
    throw new TypeError("Worker rawBody must contain the exact request bytes");
  }
}

function validateCanonicalFields(input: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  rawBody: Uint8Array;
}): void {
  if (typeof input.method !== "string" || !/^[A-Z]{3,10}$/.test(input.method)) {
    throw new TypeError("Worker HTTP method is malformed");
  }
  if (typeof input.path !== "string" || input.path.length < 1 || input.path.length > 2048 ||
      !input.path.startsWith("/") || /[?#%\u0000-\u0020\u007f]/.test(input.path) ||
      input.path.includes("\\") || input.path.includes("//") ||
      input.path.split("/").some(segment => segment === "." || segment === "..")) {
    throw new TypeError("Worker canonical path must be an unambiguous pathname without query, fragment, encoding or dot segments");
  }
  if (typeof input.timestamp !== "string" || !/^\d{10}$/.test(input.timestamp) ||
      !Number.isSafeInteger(Number(input.timestamp))) {
    throw new TypeError("Worker timestamp must be a Unix epoch value in seconds");
  }
  if (typeof input.nonce !== "string" || !/^[a-f0-9]{32,128}$/i.test(input.nonce)) {
    throw new TypeError("Worker nonce must contain 128 to 512 bits of hexadecimal entropy");
  }
  if (!(input.rawBody instanceof Uint8Array)) {
    throw new TypeError("Worker rawBody must contain the exact request bytes");
  }
}
