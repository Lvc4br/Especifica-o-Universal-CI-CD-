import { createHash, randomBytes } from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { PgPoolLike } from "./postgres-store.js";
import {
  executionPolicyDigest,
  issueExecutionGrant,
  EXECUTION_CAPABILITIES,
  verifyExecutionGrant,
  type ExecutionCapability,
  type ExecutionGrantClaims,
  type ExecutionGrantBinding
} from "./execution-grant.js";

export interface DurableExecutionGrantRecord extends ExecutionGrantBinding {
  grantId: string;
  tokenSha256: string;
  keyId: string;
  policySha256: string;
  allowedCapabilities: ExecutionCapability[];
  issuedAt: string;
  expiresAt: string;
}

export interface ActiveExecutionGrantLeaseWindow {
  databaseNow: string;
  leaseExpiresAt: string;
}

export interface ExecutionGrantPersistence {
  getActiveLeaseWindow(binding: ExecutionGrantBinding): Promise<ActiveExecutionGrantLeaseWindow | undefined>;
  persistIfLeaseActive(record: DurableExecutionGrantRecord): Promise<boolean>;
  getGrant(grantId: string): Promise<DurableExecutionGrantRecord | undefined>;
  revokeGrant(grantId: string, workerId?: string): Promise<boolean>;
  consumeGrant(input: {
    grantId: string;
    tokenSha256: string;
    workerId: string;
    jobId: string;
    repository: string;
    pullRequestNumber: number;
    headSha: string;
    leaseGeneration: number;
    policySha256: string;
    allowedCapabilities: readonly ExecutionCapability[];
  }): Promise<"consumed" | "already-consumed" | "revoked" | "expired" | "stale" | "invalid">;
}

export interface IssueDurableExecutionGrantInput extends ExecutionGrantBinding {
  keyId: string;
  privateKey: KeyObject;
  policy: unknown;
  allowedCapabilities: readonly ExecutionCapability[];
  ttlSeconds?: number;
  now?: () => number;
}

export interface DurableExecutionGrantServiceOptions {
  persistence: ExecutionGrantPersistence;
  resolvePublicKey(keyId: string): Promise<KeyObject | undefined>;
  now?: () => number;
}

/**
 * Issues a signed grant only after PostgreSQL atomically confirms the exact
 * active lease and persists the token digest. The bearer token itself is
 * returned once and is never stored.
 */
export async function issueDurableExecutionGrant(
  input: IssueDurableExecutionGrantInput,
  options: Pick<DurableExecutionGrantServiceOptions, "persistence" | "now">
): Promise<{ token: string; claims: ExecutionGrantClaims } | undefined> {
  if (!input || typeof input !== "object" || !options?.persistence) {
    throw new TypeError("grant issuance input and persistence are required");
  }
  const policySha256 = executionPolicyDigest(input.policy);
  const grantId = randomBytes(16).toString("hex");
  const leaseWindow = await options.persistence.getActiveLeaseWindow(input);
  if (!leaseWindow) return undefined;
  const nowMs = Date.parse(leaseWindow.databaseNow);
  const leaseExpiresAtMs = Date.parse(leaseWindow.leaseExpiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(leaseExpiresAtMs) || leaseExpiresAtMs <= nowMs) {
    throw new Error("PostgreSQL returned invalid active lease timestamps");
  }
  const requestedTtlSeconds = input.ttlSeconds ?? 300;
  if (!Number.isSafeInteger(requestedTtlSeconds) || requestedTtlSeconds < 30 || requestedTtlSeconds > 3600) {
    throw new TypeError("grant TTL must be an integer between 30 and 3600 seconds");
  }
  const effectiveTtlSeconds = Math.min(requestedTtlSeconds, Math.floor((leaseExpiresAtMs - nowMs) / 1000));
  if (effectiveTtlSeconds < 30) return undefined;
  const token = issueExecutionGrant({
    workerId: input.workerId,
    jobId: input.jobId,
    repository: input.repository,
    pullRequestNumber: input.pullRequestNumber,
    headSha: input.headSha,
    leaseGeneration: input.leaseGeneration,
    keyId: input.keyId,
    privateKey: input.privateKey,
    policySha256,
    allowedCapabilities: input.allowedCapabilities,
    ttlSeconds: effectiveTtlSeconds,
    now: () => nowMs,
    grantId
  });
  const claims = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as ExecutionGrantClaims;
  const record: DurableExecutionGrantRecord = {
    grantId: claims.grantId,
    tokenSha256: sha256(token),
    workerId: claims.workerId,
    jobId: claims.jobId,
    repository: claims.repository,
    pullRequestNumber: claims.pullRequestNumber,
    headSha: claims.headSha,
    leaseGeneration: claims.leaseGeneration,
    keyId: claims.keyId,
    policySha256: claims.policySha256,
    allowedCapabilities: claims.allowedCapabilities,
    issuedAt: claims.issuedAt,
    expiresAt: claims.expiresAt
  };
  const persisted = await options.persistence.persistIfLeaseActive(record);
  return persisted ? { token, claims } : undefined;
}

/**
 * Verifies the signature against the durable record, then atomically consumes
 * the grant once while rechecking the live fenced lease in PostgreSQL.
 */
export async function consumeDurableExecutionGrant(
  token: string,
  options: DurableExecutionGrantServiceOptions
): Promise<{ accepted: true; claims: ExecutionGrantClaims } | { accepted: false; reason: string }> {
  if (!options || !options.persistence || typeof options.resolvePublicKey !== "function") {
    return { accepted: false, reason: "grant service configuration is invalid" };
  }
  const grantId = readGrantId(token);
  if (!grantId) return { accepted: false, reason: "grant token is malformed" };
  const record = await options.persistence.getGrant(grantId);
  if (!record) return { accepted: false, reason: "grant is not registered" };

  const leaseWindow = await options.persistence.getActiveLeaseWindow(record);
  if (!leaseWindow) return { accepted: false, reason: "stale" };
  const databaseNowMs = Date.parse(leaseWindow.databaseNow);
  if (!Number.isFinite(databaseNowMs)) {
    return { accepted: false, reason: "grant service database clock is invalid" };
  }
  const verified = await verifyExecutionGrant(token, {
    resolvePublicKey: options.resolvePublicKey,
    expected: {
      workerId: record.workerId,
      jobId: record.jobId,
      repository: record.repository,
      pullRequestNumber: record.pullRequestNumber,
      headSha: record.headSha,
      leaseGeneration: record.leaseGeneration,
      policySha256: record.policySha256,
      allowedCapabilities: record.allowedCapabilities
    },
    now: () => databaseNowMs
  });
  if (!verified.valid) return { accepted: false, reason: "grant signature or binding is invalid" };
  if (sha256(token) !== record.tokenSha256) {
    return { accepted: false, reason: "grant token does not match the registered token" };
  }

  const result = await options.persistence.consumeGrant({
    grantId,
    tokenSha256: record.tokenSha256,
    workerId: record.workerId,
    jobId: record.jobId,
    repository: record.repository,
    pullRequestNumber: record.pullRequestNumber,
    headSha: record.headSha,
    leaseGeneration: record.leaseGeneration,
    policySha256: record.policySha256,
    allowedCapabilities: record.allowedCapabilities
  });
  if (result !== "consumed") return { accepted: false, reason: result };
  return { accepted: true, claims: verified.claims };
}

export async function revokeDurableExecutionGrant(
  grantId: string,
  persistence: ExecutionGrantPersistence,
  workerId?: string
): Promise<boolean> {
  if (typeof grantId !== "string" || !/^[a-f0-9]{32}$/.test(grantId)) {
    throw new TypeError("grantId must be 128-bit lowercase hexadecimal");
  }
  return persistence.revokeGrant(grantId, workerId);
}

export class PostgresExecutionGrantStore implements ExecutionGrantPersistence {
  constructor(private readonly pool: PgPoolLike) {}

  async getActiveLeaseWindow(binding: ExecutionGrantBinding): Promise<ActiveExecutionGrantLeaseWindow | undefined> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ database_now: string; lease_expires_at: string }>(
        `SELECT clock_timestamp() AS database_now, lease_expires_at
         FROM uci_cd_jobs
         WHERE id = $1 AND state = 'running' AND lease_owner = $2
           AND lease_generation = $3 AND lease_expires_at > clock_timestamp()
           AND repository = $4 AND pull_request_number = $5
           AND lower(head_sha) = lower($6)`,
        [binding.jobId, binding.workerId, binding.leaseGeneration, binding.repository,
          binding.pullRequestNumber, binding.headSha]
      );
      const row = result.rows[0];
      return row ? {
        databaseNow: new Date(row.database_now).toISOString(),
        leaseExpiresAt: new Date(row.lease_expires_at).toISOString()
      } : undefined;
    } finally {
      client.release();
    }
  }

  async persistIfLeaseActive(record: DurableExecutionGrantRecord): Promise<boolean> {
    validateRecord(record);
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      const lease = await client.query<{
        id: string;
        lease_expires_at: string;
      }>(
        `SELECT id, lease_expires_at
         FROM uci_cd_jobs
         WHERE id = $1
           AND state = 'running'
           AND lease_owner = $2
           AND lease_generation = $3
           AND lease_expires_at > clock_timestamp()
           AND lease_expires_at >= $7::timestamptz
           AND $8::timestamptz <= clock_timestamp()
           AND repository = $4
           AND pull_request_number = $5
           AND lower(head_sha) = lower($6)
         FOR UPDATE`,
        [record.jobId, record.workerId, record.leaseGeneration, record.repository,
          record.pullRequestNumber, record.headSha, record.expiresAt, record.issuedAt]
      );
      if (lease.rows.length !== 1) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return false;
      }
      await client.query(
        `INSERT INTO uci_cd_execution_grants
           (grant_id, token_sha256, job_id, worker_id, repository,
            pull_request_number, head_sha, lease_generation, key_id,
            policy_sha256, allowed_capabilities, issued_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13)`,
        [record.grantId, record.tokenSha256, record.jobId, record.workerId,
          record.repository, record.pullRequestNumber, record.headSha,
          record.leaseGeneration, record.keyId, record.policySha256,
          JSON.stringify(record.allowedCapabilities), record.issuedAt, record.expiresAt]
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return true;
    } catch (error) {
      if (transactionOpen) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async getGrant(grantId: string): Promise<DurableExecutionGrantRecord | undefined> {
    if (!/^[a-f0-9]{32}$/.test(grantId)) return undefined;
    const client = await this.pool.connect();
    try {
      const result = await client.query<Record<string, unknown>>(
        `SELECT grant_id, token_sha256, worker_id, job_id, repository,
                pull_request_number, head_sha, lease_generation, key_id,
                policy_sha256, allowed_capabilities, issued_at, expires_at
         FROM uci_cd_execution_grants
         WHERE grant_id = $1 AND revoked_at IS NULL AND consumed_at IS NULL
           AND expires_at > clock_timestamp()`,
        [grantId]
      );
      const row = result.rows[0];
      if (!row) return undefined;
      const capabilities = typeof row.allowed_capabilities === "string"
        ? JSON.parse(row.allowed_capabilities)
        : row.allowed_capabilities;
      if (!Array.isArray(capabilities)) return undefined;
      return {
        grantId: String(row.grant_id).trim(),
        tokenSha256: String(row.token_sha256).trim(),
        workerId: String(row.worker_id),
        jobId: String(row.job_id),
        repository: String(row.repository),
        pullRequestNumber: Number(row.pull_request_number),
        headSha: String(row.head_sha).trim(),
        leaseGeneration: Number(row.lease_generation),
        keyId: String(row.key_id),
        policySha256: String(row.policy_sha256).trim(),
        allowedCapabilities: capabilities as ExecutionCapability[],
        issuedAt: new Date(String(row.issued_at)).toISOString(),
        expiresAt: new Date(String(row.expires_at)).toISOString()
      };
    } finally {
      client.release();
    }
  }

  async revokeGrant(grantId: string, workerId?: string): Promise<boolean> {
    if (!/^[a-f0-9]{32}$/.test(grantId)) throw new TypeError("grantId is malformed");
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `UPDATE uci_cd_execution_grants
         SET revoked_at = clock_timestamp()
         WHERE grant_id = $1 AND revoked_at IS NULL AND consumed_at IS NULL
           AND ($2::text IS NULL OR worker_id = $2)`,
        [grantId, workerId ?? null]
      );
      return result.rowCount === 1;
    } finally {
      client.release();
    }
  }

  async consumeGrant(input: {
    grantId: string;
    tokenSha256: string;
    workerId: string;
    jobId: string;
    repository: string;
    pullRequestNumber: number;
    headSha: string;
    leaseGeneration: number;
    policySha256: string;
    allowedCapabilities: readonly ExecutionCapability[];
  }): Promise<"consumed" | "already-consumed" | "revoked" | "expired" | "stale" | "invalid"> {
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      const grant = await client.query<{
        token_sha256: string; worker_id: string; job_id: string;
        repository: string; pull_request_number: number; head_sha: string;
        lease_generation: number; policy_sha256: string;
        allowed_capabilities: unknown; expires_at: string; expired: boolean;
        revoked_at: string | null; consumed_at: string | null;
      }>(
        `SELECT token_sha256, worker_id, job_id, repository, pull_request_number,
                head_sha, lease_generation, policy_sha256, allowed_capabilities,
                expires_at, (expires_at <= clock_timestamp()) AS expired,
                revoked_at, consumed_at
         FROM uci_cd_execution_grants
         WHERE grant_id = $1
         FOR UPDATE`,
        [input.grantId]
      );
      const row = grant.rows[0];
      if (!row) {
        await client.query("COMMIT"); transactionOpen = false; return "invalid";
      }
      if (row.revoked_at) {
        await client.query("COMMIT"); transactionOpen = false; return "revoked";
      }
      if (row.consumed_at) {
        await client.query("COMMIT"); transactionOpen = false; return "already-consumed";
      }
      if (row.expired) {
        await client.query("COMMIT"); transactionOpen = false; return "expired";
      }
      const storedCapabilities = typeof row.allowed_capabilities === "string"
        ? JSON.parse(row.allowed_capabilities)
        : row.allowed_capabilities;
      if (row.token_sha256.trim() !== input.tokenSha256 ||
          row.worker_id !== input.workerId || row.job_id !== input.jobId ||
          row.repository.toLowerCase() !== input.repository.toLowerCase() ||
          Number(row.pull_request_number) !== input.pullRequestNumber ||
          row.head_sha.trim().toLowerCase() !== input.headSha.toLowerCase() ||
          Number(row.lease_generation) !== input.leaseGeneration ||
          row.policy_sha256.trim() !== input.policySha256 ||
          JSON.stringify(storedCapabilities) !== JSON.stringify([...input.allowedCapabilities])) {
        await client.query("COMMIT"); transactionOpen = false; return "invalid";
      }
      const lease = await client.query(
        `SELECT id FROM uci_cd_jobs
         WHERE id = $1 AND state = 'running' AND lease_owner = $2
           AND lease_generation = $3 AND lease_expires_at > clock_timestamp()
           AND repository = $4 AND pull_request_number = $5
           AND lower(head_sha) = lower($6)
         FOR UPDATE`,
        [input.jobId, input.workerId, input.leaseGeneration, input.repository,
          input.pullRequestNumber, input.headSha]
      );
      if (lease.rows.length !== 1) {
        await client.query("COMMIT"); transactionOpen = false; return "stale";
      }
      const updated = await client.query(
        `UPDATE uci_cd_execution_grants
         SET consumed_at = clock_timestamp()
         WHERE grant_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL
           AND expires_at > clock_timestamp()`,
        [input.grantId]
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return updated.rowCount === 1 ? "consumed" : "already-consumed";
    } catch (error) {
      if (transactionOpen) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      }
      throw error;
    } finally {
      client.release();
    }
  }
}

function readGrantId(token: string): string | undefined {
  if (typeof token !== "string" || token.length > 16_384) return undefined;
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0])) return undefined;
  try {
    const bytes = Buffer.from(parts[0], "base64url");
    if (bytes.toString("base64url") !== parts[0]) return undefined;
    const claims = JSON.parse(bytes.toString("utf8")) as { grantId?: unknown };
    return typeof claims.grantId === "string" && /^[a-f0-9]{32}$/.test(claims.grantId)
      ? claims.grantId
      : undefined;
  } catch {
    return undefined;
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function validateRecord(record: DurableExecutionGrantRecord): void {
  if (!record || !/^[a-f0-9]{32}$/.test(record.grantId) ||
      !/^[a-f0-9]{64}$/.test(record.tokenSha256) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(record.workerId) ||
      typeof record.jobId !== "string" || !record.jobId || record.jobId.trim() !== record.jobId ||
      !/^[^/\\s]{1,100}\/[^/\\s]{1,100}$/.test(record.repository) ||
      !Number.isSafeInteger(record.pullRequestNumber) || record.pullRequestNumber < 1 ||
      typeof record.headSha !== "string" || !/^[a-f0-9]{40}$/.test(record.headSha) ||
      !Number.isSafeInteger(record.leaseGeneration) || record.leaseGeneration < 1 ||
      typeof record.keyId !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(record.keyId) ||
      !/^[a-f0-9]{64}$/.test(record.policySha256) ||
      !Array.isArray(record.allowedCapabilities) ||
      record.allowedCapabilities.length < 1 ||
      record.allowedCapabilities.length > EXECUTION_CAPABILITIES.length ||
      record.allowedCapabilities.some(capability => !EXECUTION_CAPABILITIES.includes(capability)) ||
      new Set(record.allowedCapabilities).size !== record.allowedCapabilities.length ||
      !Number.isFinite(Date.parse(record.issuedAt)) ||
      !Number.isFinite(Date.parse(record.expiresAt)) ||
      Date.parse(record.expiresAt) <= Date.parse(record.issuedAt)) {
    throw new TypeError("durable execution grant record is malformed");
  }
}
