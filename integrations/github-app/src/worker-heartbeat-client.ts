import { createHmac, randomBytes } from "node:crypto";
import { buildWorkerRequestCanonical } from "./worker-authentication.js";
import { WORKER_HEARTBEAT_PATH } from "./worker-heartbeat.js";

export interface SignedWorkerHeartbeatRequest {
  method: "POST";
  path: typeof WORKER_HEARTBEAT_PATH;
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

export interface SignWorkerHeartbeatRequestInput {
  workerId: string;
  secret: string;
  jobId: string;
  leaseGeneration: number;
  now?: () => number;
  nonce?: string;
}

/** Build and HMAC-sign the exact canonical heartbeat JSON body. */
export function signWorkerHeartbeatRequest(
  input: SignWorkerHeartbeatRequestInput
): SignedWorkerHeartbeatRequest {
  if (!input || typeof input.workerId !== "string" || !input.workerId.trim() || input.workerId.length > 256) {
    throw new TypeError("workerId is required and must be at most 256 characters");
  }
  if (typeof input.secret !== "string" || input.secret.length < 32) {
    throw new TypeError("worker secret must contain at least 32 characters");
  }
  if (typeof input.jobId !== "string" || !input.jobId.trim() || input.jobId.length > 256) {
    throw new TypeError("jobId is required and must be at most 256 characters");
  }
  if (!Number.isSafeInteger(input.leaseGeneration) || input.leaseGeneration < 1) {
    throw new TypeError("leaseGeneration must be a positive safe integer");
  }
  const nowMs = (input.now ?? Date.now)();
  if (!Number.isFinite(nowMs)) throw new TypeError("now must return a finite timestamp");
  const timestamp = String(Math.floor(nowMs / 1000));
  const nonce = input.nonce ?? randomBytes(24).toString("hex");
  if (!/^[a-f0-9]{32,128}$/i.test(nonce)) {
    throw new TypeError("nonce must contain 32 to 128 hexadecimal characters");
  }
  const rawBody = Buffer.from(JSON.stringify({
    jobId: input.jobId,
    leaseGeneration: input.leaseGeneration
  }));
  const canonical = buildWorkerRequestCanonical({
    method: "POST",
    path: WORKER_HEARTBEAT_PATH,
    timestamp,
    nonce,
    rawBody
  });
  const signature = "v1=" + createHmac("sha256", input.secret).update(canonical, "utf8").digest("hex");
  return {
    method: "POST",
    path: WORKER_HEARTBEAT_PATH,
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
