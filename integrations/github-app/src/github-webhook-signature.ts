import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export interface VerifiedGitHubWebhook {
  deliveryId: string;
  bodySha256: string;
}

/**
 * Verify GitHub's X-Hub-Signature-256 against the exact raw request bytes.
 * The caller must capture the body before JSON parsing or middleware mutation.
 */
export function verifyGitHubWebhook(input: {
  rawBody: Uint8Array;
  signature: string | undefined;
  deliveryId: string | undefined;
  secret: string;
}): VerifiedGitHubWebhook {
  if (!(input.rawBody instanceof Uint8Array)) {
    throw new TypeError("rawBody must contain the original request bytes");
  }
  if (typeof input.secret !== "string" || input.secret.length === 0) {
    throw new TypeError("webhook secret is required");
  }
  if (typeof input.signature !== "string" ||
      !/^sha256=[a-f0-9]{64}$/.test(input.signature)) {
    throw new TypeError("GitHub webhook signature is missing or malformed");
  }
  if (typeof input.deliveryId !== "string" ||
      input.deliveryId.length === 0 ||
      input.deliveryId.length > 256 ||
      input.deliveryId.trim() !== input.deliveryId ||
      /[\r\n]/.test(input.deliveryId)) {
    throw new TypeError("GitHub delivery ID is missing or malformed");
  }

  const body = Buffer.from(input.rawBody);
  const expected = createHmac("sha256", input.secret).update(body).digest();
  const supplied = Buffer.from(input.signature.slice("sha256=".length), "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new Error("GitHub webhook signature verification failed");
  }

  return {
    deliveryId: input.deliveryId,
    bodySha256: createHash("sha256").update(body).digest("hex")
  };
}
