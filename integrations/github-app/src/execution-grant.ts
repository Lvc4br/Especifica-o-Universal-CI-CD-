import {
  createHash,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject
} from "node:crypto";

export const EXECUTION_GRANT_SCHEMA_VERSION = "1.0" as const;
export const EXECUTION_GRANT_MAX_TTL_SECONDS = 60 * 60;
export const EXECUTION_GRANT_MIN_TTL_SECONDS = 30;

export const EXECUTION_CAPABILITIES = [
  "lint",
  "code-analysis",
  "build",
  "test",
  "security"
] as const;

export type ExecutionCapability = typeof EXECUTION_CAPABILITIES[number];

export interface ExecutionGrantClaims {
  schemaVersion: typeof EXECUTION_GRANT_SCHEMA_VERSION;
  grantId: string;
  keyId: string;
  workerId: string;
  jobId: string;
  repository: string;
  pullRequestNumber: number;
  headSha: string;
  leaseGeneration: number;
  policySha256: string;
  allowedCapabilities: ExecutionCapability[];
  issuedAt: string;
  expiresAt: string;
}

export interface ExecutionGrantBinding {
  workerId: string;
  jobId: string;
  repository: string;
  pullRequestNumber: number;
  headSha: string;
  leaseGeneration: number;
}

export interface IssueExecutionGrantInput extends ExecutionGrantBinding {
  keyId: string;
  privateKey: KeyObject;
  policySha256: string;
  allowedCapabilities: readonly ExecutionCapability[];
  now?: () => number;
  ttlSeconds?: number;
  grantId?: string;
}

export interface VerifyExecutionGrantOptions {
  resolvePublicKey(keyId: string): Promise<KeyObject | undefined>;
  expected: ExecutionGrantBinding & {
    policySha256: string;
    allowedCapabilities: readonly ExecutionCapability[];
  };
  now?: () => number;
  maxFutureClockSkewSeconds?: number;
}

export type ExecutionGrantValidation =
  | { valid: true; claims: ExecutionGrantClaims }
  | { valid: false; issues: string[] };

/**
 * Issue a compact Ed25519-signed grant. The private signing key must remain
 * in the control plane; workers receive only the public verification key.
 */
export function issueExecutionGrant(input: IssueExecutionGrantInput): string {
  validateBinding(input);
  if (!input || !(input.privateKey instanceof Object) ||
      input.privateKey.type !== "private" || input.privateKey.asymmetricKeyType !== "ed25519") {
    throw new TypeError("An Ed25519 private key is required");
  }
  if (typeof input.keyId !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(input.keyId)) {
    throw new TypeError("keyId is malformed");
  }
  if (!/^[a-f0-9]{64}$/i.test(input.policySha256)) {
    throw new TypeError("policySha256 must be a SHA-256 hex digest");
  }
  const capabilities = normalizeCapabilities(input.allowedCapabilities);
  const ttl = input.ttlSeconds ?? 300;
  if (!Number.isSafeInteger(ttl) ||
      ttl < EXECUTION_GRANT_MIN_TTL_SECONDS ||
      ttl > EXECUTION_GRANT_MAX_TTL_SECONDS) {
    throw new RangeError("Execution grant TTL must be between 30 and 3600 seconds");
  }
  const nowMs = (input.now ?? Date.now)();
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new TypeError("now must return epoch milliseconds");
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttl * 1000).toISOString();
  const grantId = input.grantId ?? randomBytes(16).toString("hex");
  if (!/^[a-f0-9]{32}$/i.test(grantId)) throw new TypeError("grantId must contain 128 bits of hexadecimal entropy");

  const claims: ExecutionGrantClaims = {
    schemaVersion: EXECUTION_GRANT_SCHEMA_VERSION,
    grantId: grantId.toLowerCase(),
    keyId: input.keyId,
    workerId: input.workerId,
    jobId: input.jobId,
    repository: input.repository,
    pullRequestNumber: input.pullRequestNumber,
    headSha: input.headSha.toLowerCase(),
    leaseGeneration: input.leaseGeneration,
    policySha256: input.policySha256.toLowerCase(),
    allowedCapabilities: capabilities,
    issuedAt,
    expiresAt
  };
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const signature = cryptoSign(null, Buffer.from(payload, "ascii"), input.privateKey).toString("base64url");
  return payload + "." + signature;
}

/**
 * Verify signature, key rotation, expiry and exact lease/job binding before a
 * worker starts any untrusted checkout process.
 */
export async function verifyExecutionGrant(
  token: string,
  options: VerifyExecutionGrantOptions
): Promise<ExecutionGrantValidation> {
  const issues: string[] = [];
  if (!options || typeof options !== "object" ||
      typeof options.resolvePublicKey !== "function" ||
      !options.expected || typeof options.expected !== "object" ||
      (options.now !== undefined && typeof options.now !== "function") ||
      (options.maxFutureClockSkewSeconds !== undefined &&
        (!Number.isSafeInteger(options.maxFutureClockSkewSeconds) ||
          options.maxFutureClockSkewSeconds < 0 ||
          options.maxFutureClockSkewSeconds > 300))) {
    return { valid: false, issues: ["grant verification options are malformed"] };
  }
  if (typeof token !== "string" || token.length < 1 || token.length > 16_384) {
    return { valid: false, issues: ["grant token is missing or exceeds 16 KiB"] };
  }
  const parts = token.split(".");
  if (parts.length !== 2 || !isBase64Url(parts[0]) || !isBase64Url(parts[1])) {
    return { valid: false, issues: ["grant token encoding is malformed"] };
  }

  let decoded: unknown;
  try {
    const bytes = Buffer.from(parts[0], "base64url");
    if (bytes.toString("base64url") !== parts[0]) {
      return { valid: false, issues: ["grant payload encoding is non-canonical"] };
    }
    decoded = JSON.parse(bytes.toString("utf8"));
  } catch {
    return { valid: false, issues: ["grant payload is not valid JSON"] };
  }
  if (!isClaims(decoded)) return { valid: false, issues: ["grant claims are malformed"] };

  let publicKey: KeyObject | undefined;
  try {
    publicKey = await options.resolvePublicKey(decoded.keyId);
  } catch {
    return { valid: false, issues: ["grant verification key is unavailable"] };
  }
  if (!publicKey || publicKey.type !== "public" || publicKey.asymmetricKeyType !== "ed25519") {
    return { valid: false, issues: ["grant verification key is unknown or invalid"] };
  }

  let signature: Buffer;
  try {
    signature = Buffer.from(parts[1], "base64url");
    if (signature.toString("base64url") !== parts[1] || signature.length !== 64 ||
        !cryptoVerify(null, Buffer.from(parts[0], "ascii"), publicKey, signature)) {
      return { valid: false, issues: ["grant signature is invalid"] };
    }
  } catch {
    return { valid: false, issues: ["grant signature is invalid"] };
  }

  try {
    validateBinding(options.expected);
    if (decoded.workerId !== options.expected.workerId ||
        decoded.jobId !== options.expected.jobId ||
        decoded.repository.toLowerCase() !== options.expected.repository.toLowerCase() ||
        decoded.pullRequestNumber !== options.expected.pullRequestNumber ||
        decoded.headSha.toLowerCase() !== options.expected.headSha.toLowerCase() ||
        decoded.leaseGeneration !== options.expected.leaseGeneration) {
      issues.push("grant is not bound to the active worker, job, repository, PR, head SHA and lease generation");
    }
    const expectedCapabilities = normalizeCapabilities(options.expected.allowedCapabilities);
    const grantCapabilities = normalizeCapabilities(decoded.allowedCapabilities);
    if (decoded.policySha256.toLowerCase() !== options.expected.policySha256.toLowerCase()) {
      issues.push("grant policy digest does not match the approved policy");
    }
    if (grantCapabilities.length !== expectedCapabilities.length ||
        grantCapabilities.some((capability, index) => capability !== expectedCapabilities[index])) {
      issues.push("grant capabilities do not exactly match the approved capability set");
    }
  } catch {
    issues.push("expected execution binding is malformed");
  }

  let nowMs: number;
  try {
    nowMs = (options.now ?? Date.now)();
  } catch {
    issues.push("verification clock failed");
    nowMs = Number.NaN;
  }
  const skew = options.maxFutureClockSkewSeconds ?? 30;
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 ||
      !Number.isSafeInteger(skew) || skew < 0 || skew > 300) {
    issues.push("verification clock or clock-skew configuration is invalid");
  } else {
    const issued = Date.parse(decoded.issuedAt);
    const expires = Date.parse(decoded.expiresAt);
    if (!Number.isFinite(issued) || !Number.isFinite(expires) ||
        new Date(issued).toISOString() !== decoded.issuedAt ||
        new Date(expires).toISOString() !== decoded.expiresAt ||
        expires <= issued ||
        expires - issued > EXECUTION_GRANT_MAX_TTL_SECONDS * 1000) {
      issues.push("grant timestamps or lifetime are invalid");
    } else {
      if (issued > nowMs + skew * 1000) issues.push("grant was issued too far in the future");
      if (expires <= nowMs) issues.push("grant has expired");
    }
  }

  if (issues.length) return { valid: false, issues };
  return { valid: true, claims: decoded };
}

export function executionPolicyDigest(policy: unknown): string {
  const serialized = canonicalJson(policy);
  if (Buffer.byteLength(serialized, "utf8") > 1024 * 1024) {
    throw new RangeError("policy must serialize to at most 1 MiB");
  }
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

function canonicalJson(value: unknown, ancestors = new Set<object>()): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("policy must contain only finite JSON numbers");
    return JSON.stringify(value);
  }
  if (typeof value !== "object") {
    throw new TypeError("policy must contain only JSON-compatible values");
  }
  if (ancestors.has(value)) throw new TypeError("policy must not contain circular references");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          throw new TypeError("policy arrays must not contain sparse entries");
        }
        items.push(canonicalJson(value[index], ancestors));
      }
      if (Reflect.ownKeys(value).some(key =>
        typeof key === "symbol" ||
        (key !== "length" && !(typeof key === "string" && /^(0|[1-9][0-9]*)$/.test(key) &&
          Number(key) < value.length)))) {
        throw new TypeError("policy arrays must not contain extra properties");
      }
      return "[" + items.join(",") + "]";
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("policy objects must be plain JSON objects");
    }
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(descriptors);
    if (keys.some(key => typeof key === "symbol")) {
      throw new TypeError("policy objects must not contain symbol keys");
    }
    const serialized: string[] = [];
    for (const key of (keys as string[]).sort()) {
      const descriptor = descriptors[key];
      if (!descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("policy objects must contain enumerable data properties only");
      }
      serialized.push(JSON.stringify(key) + ":" + canonicalJson(descriptor.value, ancestors));
    }
    return "{" + serialized.join(",") + "}";
  } finally {
    ancestors.delete(value);
  }
}

function normalizeCapabilities(value: readonly ExecutionCapability[]): ExecutionCapability[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > EXECUTION_CAPABILITIES.length) {
    throw new TypeError("At least one allowlisted execution capability is required");
  }
  const normalized = [...value];
  if (normalized.some(item => !EXECUTION_CAPABILITIES.includes(item)) ||
      new Set(normalized).size !== normalized.length) {
    throw new TypeError("Execution capabilities contain an unsupported or duplicate value");
  }
  return normalized.sort();
}

function validateBinding(value: ExecutionGrantBinding): void {
  if (!value || typeof value !== "object" ||
      typeof value.workerId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value.workerId) ||
      typeof value.jobId !== "string" || value.jobId.length < 1 || value.jobId.length > 512 ||
      value.jobId.trim() !== value.jobId ||
      typeof value.repository !== "string" || !/^[^/\s]{1,100}\/[^/\s]{1,100}$/.test(value.repository) ||
      !Number.isSafeInteger(value.pullRequestNumber) || value.pullRequestNumber < 1 ||
      typeof value.headSha !== "string" || !/^[a-f0-9]{40}$/i.test(value.headSha) ||
      !Number.isSafeInteger(value.leaseGeneration) || value.leaseGeneration < 1) {
    throw new TypeError("Execution grant binding is malformed");
  }
}

function isClaims(value: unknown): value is ExecutionGrantClaims {
  if (!isRecord(value)) return false;
  const keys = [
    "schemaVersion", "grantId", "keyId", "workerId", "jobId", "repository",
    "pullRequestNumber", "headSha", "leaseGeneration", "policySha256",
    "allowedCapabilities", "issuedAt", "expiresAt"
  ];
  if (Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) return false;
  try {
    if (value.schemaVersion !== EXECUTION_GRANT_SCHEMA_VERSION ||
        typeof value.grantId !== "string" || !/^[a-f0-9]{32}$/.test(value.grantId) ||
        typeof value.keyId !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(value.keyId) ||
        typeof value.policySha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.policySha256) ||
        typeof value.issuedAt !== "string" || typeof value.expiresAt !== "string") return false;
    validateBinding(value as unknown as ExecutionGrantBinding);
    normalizeCapabilities(value.allowedCapabilities as ExecutionCapability[]);
    return true;
  } catch {
    return false;
  }
}

function isBase64Url(value: string): boolean {
  return value.length > 0 && /^[A-Za-z0-9_-]+$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
