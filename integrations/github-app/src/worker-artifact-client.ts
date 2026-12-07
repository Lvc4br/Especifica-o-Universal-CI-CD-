import { createHmac, randomBytes } from "node:crypto";
import { buildWorkerRequestCanonical } from "./worker-authentication.js";
import { WORKER_ARTIFACT_INGRESS_PATH } from "./worker-artifact-ingress.js";

const DEFAULT_MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_BODY_BYTES = 10 * 1024 * 1024;

export interface SignedWorkerArtifactRequest {
  method: "POST";
  path: typeof WORKER_ARTIFACT_INGRESS_PATH;
  timestamp: string;
  nonce: string;
  signature: string;
  rawBody: Buffer;
  headers: {
    "content-type": "application/json";
    "x-uci-worker-id": string;
    "x-uci-worker-timestamp": string;
    "x-uci-worker-nonce": string;
    "x-uci-worker-signature": string;
  };
}

export interface SignWorkerArtifactRequestInput {
  workerId: string;
  secret: string;
  rawBody: Uint8Array;
  now?: () => number;
  nonce?: string;
  maxBodyBytes?: number;
}

/**
 * Signs already-serialized JSON bytes for the trusted worker artifact endpoint.
 * The worker must obtain the secret from its isolated runtime's secret provider;
 * never include it in repository files, logs or artifact payloads.
 */
export function signWorkerArtifactRequest(
  input: SignWorkerArtifactRequestInput
): SignedWorkerArtifactRequest {
  if (!input || typeof input.workerId !== "string" || !input.workerId.trim()) {
    throw new TypeError("workerId is required");
  }
  if (typeof input.secret !== "string" || input.secret.length < 32) {
    throw new TypeError("worker secret must contain at least 32 characters");
  }
  if (!(input.rawBody instanceof Uint8Array)) {
    throw new TypeError("rawBody must be a Uint8Array");
  }
  const maxBodyBytes = input.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > MAX_BODY_BYTES) {
    throw new RangeError("maxBodyBytes must be between 1 byte and 10 MiB");
  }
  if (input.rawBody.byteLength > maxBodyBytes) {
    throw new RangeError("Worker artifact request body exceeds the configured limit");
  }

  const nowMs = (input.now ?? Date.now)();
  if (!Number.isFinite(nowMs)) throw new TypeError("now must return a finite timestamp");
  const timestamp = String(Math.floor(nowMs / 1000));
  const nonce = input.nonce ?? randomBytes(24).toString("hex");
  if (!/^[a-f0-9]{32,128}$/i.test(nonce)) {
    throw new TypeError("nonce must contain 32 to 128 hexadecimal characters");
  }

  const rawBody = Buffer.from(input.rawBody);
  const canonical = buildWorkerRequestCanonical({
    workerId: input.workerId,
    method: "POST",
    path: WORKER_ARTIFACT_INGRESS_PATH,
    timestamp,
    nonce,
    rawBody
  });
  const signature = "v1=" + createHmac("sha256", input.secret).update(canonical, "utf8").digest("hex");

  return {
    method: "POST",
    path: WORKER_ARTIFACT_INGRESS_PATH,
    timestamp,
    nonce,
    signature,
    rawBody,
    headers: {
      "content-type": "application/json",
      "x-uci-worker-id": input.workerId,
      "x-uci-worker-timestamp": timestamp,
      "x-uci-worker-nonce": nonce,
      "x-uci-worker-signature": signature
    }
  };
}
