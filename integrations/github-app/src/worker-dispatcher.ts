import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { KeyObject } from "node:crypto";
import type { PgPoolLike } from "./postgres-store.js";
import {
  executionPolicyDigest,
  issueExecutionGrant,
  EXECUTION_CAPABILITIES,
  type ExecutionCapability,
  type ExecutionGrantClaims
} from "./execution-grant.js";
import type { LeasedPipelineJob } from "./lease-store.js";

export interface WorkerDispatchOptions {
  workerId: string;
  /** Only jobs linked to this exact active GitHub App installation may be claimed. */
  installationId: number;
  keyId: string;
  privateKey: KeyObject;
  policy: unknown;
  allowedCapabilities: readonly ExecutionCapability[];
  leaseDurationSeconds?: number;
  maxAttempts?: number;
  grantTtlSeconds?: number;
  /** @deprecated Lease and grant timestamps are derived from PostgreSQL, never this host clock. */
  now?: () => number;
}

export interface WorkerServerTimeAnchor {
  /** PostgreSQL timestamp returned by the lease-claim statement. */
  serverNow: string;
  /** Process-monotonic timestamp captured immediately before the claim query (conservative upper-bound anchor). */
  monotonicNow: number;
}

export interface DispatchedWorkerJob {
  job: LeasedPipelineJob;
  serverTimeAnchor: WorkerServerTimeAnchor;
  grantToken: string;
  grant: ExecutionGrantClaims;
}

/**
 * Claims one queued/expired job and persists its signed grant in the SAME
 * PostgreSQL transaction. A crash cannot leave a claimed lease without its
 * corresponding durable grant, or a grant for a lease that was not committed.
 *
 * This is control-plane code only: it never checks out PR code or executes it.
 */
export class PostgresWorkerDispatcher {
  constructor(private readonly pool: PgPoolLike, private readonly options: WorkerDispatchOptions) {
    validateOptions(options);
  }

  async dispatchNext(): Promise<DispatchedWorkerJob | undefined> {
    const options = this.options;
    const leaseDurationSeconds = options.leaseDurationSeconds ?? 120;
    const maxAttempts = options.maxAttempts ?? 3;
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;

      await client.query(
        `WITH exhausted AS (
           UPDATE uci_cd_jobs
           SET state = 'failure', lease_owner = NULL, lease_expires_at = NULL,
               last_error_code = 'lease_expired', updated_at = clock_timestamp()
           WHERE state = 'running'
             AND lease_expires_at <= clock_timestamp()
             AND attempt_count >= $1
             AND (SELECT COUNT(*) FROM uci_cd_installation_repositories AS link
                  WHERE lower(link.repository_full_name) = lower(uci_cd_jobs.repository)
                    AND link.active = TRUE) = 1
             AND EXISTS (SELECT 1 FROM uci_cd_installation_repositories AS link
                         WHERE link.installation_id = $2
                           AND lower(link.repository_full_name) = lower(uci_cd_jobs.repository)
                           AND link.active = TRUE)
           RETURNING id, repository, pull_request_number, head_sha
         )
         INSERT INTO uci_cd_check_run_outbox
           (job_id, event_type, payload, created_at, available_at)
         SELECT id, 'lease_expired',
           jsonb_build_object(
             'repository', repository,
             'pullRequestNumber', pull_request_number,
             'headSha', head_sha,
             'reason', 'lease_expired'
           ),
           clock_timestamp(), clock_timestamp()
         FROM exhausted
         ON CONFLICT (job_id, event_type) DO NOTHING`,
        [maxAttempts, options.installationId]
      );

      // Anchor before the round trip: pairing the later PostgreSQL timestamp with
      // this earlier monotonic instant intentionally overestimates server time,
      // which is conservative for lease-expiry decisions.
      const claimStartedMonotonic = performance.now();
      if (!Number.isFinite(claimStartedMonotonic)) {
        throw new Error("Worker monotonic clock returned an invalid dispatch anchor");
      }
      const claimed = await client.query<Record<string, unknown>>(
        `WITH candidate AS (
           SELECT id
           FROM uci_cd_jobs
           WHERE attempt_count < $3
             AND (state = 'queued' OR
                  (state = 'running' AND lease_expires_at <= clock_timestamp()))
             AND (SELECT COUNT(*) FROM uci_cd_installation_repositories AS link
                  WHERE lower(link.repository_full_name) = lower(uci_cd_jobs.repository)
                    AND link.active = TRUE) = 1
             AND EXISTS (SELECT 1 FROM uci_cd_installation_repositories AS link
                         WHERE link.installation_id = $4
                           AND lower(link.repository_full_name) = lower(uci_cd_jobs.repository)
                           AND link.active = TRUE)
           ORDER BY created_at ASC, id ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1
         )
         UPDATE uci_cd_jobs AS job
         SET state = 'running',
             lease_owner = $1,
             lease_expires_at = clock_timestamp() + ($2 * INTERVAL '1 second'),
             lease_generation = job.lease_generation + 1,
             attempt_count = job.attempt_count + 1,
             last_error_code = CASE WHEN job.state = 'running'
               THEN 'lease_expired' ELSE job.last_error_code END,
             updated_at = clock_timestamp()
         FROM candidate
         WHERE job.id = candidate.id
         RETURNING job.*, clock_timestamp() AS database_now`,
        [options.workerId, leaseDurationSeconds, maxAttempts, options.installationId]
      );

      const row = claimed.rows[0];
      const serverTimeAnchor = row ? {
        serverNow: new Date(String(row.database_now)).toISOString(),
        monotonicNow: claimStartedMonotonic
      } : undefined;
      if (serverTimeAnchor && !Number.isFinite(serverTimeAnchor.monotonicNow)) {
        throw new Error("Worker monotonic clock returned an invalid dispatch anchor");
      }
      if (!row) {
        await client.query("COMMIT");
        transactionOpen = false;
        return undefined;
      }

      const databaseNowMs = Date.parse(String(row.database_now));
      const leaseExpiresAtMs = Date.parse(String(row.lease_expires_at));
      if (!Number.isFinite(databaseNowMs) || !Number.isFinite(leaseExpiresAtMs) ||
          leaseExpiresAtMs <= databaseNowMs) {
        throw new Error("PostgreSQL returned invalid lease timestamps");
      }
      const requestedGrantTtlSeconds = options.grantTtlSeconds ?? Math.min(300, leaseDurationSeconds);
      const grantTtlSeconds = Math.min(
        requestedGrantTtlSeconds,
        Math.floor((leaseExpiresAtMs - databaseNowMs) / 1000)
      );
      if (grantTtlSeconds < 30) {
        throw new Error("The active lease has insufficient remaining time for a secure execution grant");
      }

      const job: LeasedPipelineJob = {
        id: String(row.id),
        repository: String(row.repository),
        pullRequestNumber: Number(row.pull_request_number),
        headSha: String(row.head_sha).trim(),
        state: "running",
        ...(row.check_run_id == null ? {} : { checkRunId: Number(row.check_run_id) }),
        createdAt: new Date(String(row.created_at)).toISOString(),
        updatedAt: new Date(String(row.updated_at)).toISOString(),
        leaseOwner: options.workerId,
        leaseExpiresAt: new Date(String(row.lease_expires_at)).toISOString(),
        leaseGeneration: Number(row.lease_generation),
        attemptCount: Number(row.attempt_count)
      };

      const policySha256 = executionPolicyDigest(options.policy);
      const grantToken = issueExecutionGrant({
        workerId: options.workerId,
        jobId: job.id,
        repository: job.repository,
        pullRequestNumber: job.pullRequestNumber,
        headSha: job.headSha,
        leaseGeneration: job.leaseGeneration,
        keyId: options.keyId,
        privateKey: options.privateKey,
        policySha256,
        allowedCapabilities: options.allowedCapabilities,
        ttlSeconds: grantTtlSeconds,
        now: () => databaseNowMs
      });
      const encodedClaims = grantToken.split(".")[0];
      const claims = JSON.parse(Buffer.from(encodedClaims, "base64url").toString("utf8")) as ExecutionGrantClaims;
      const tokenSha256 = createHash("sha256").update(grantToken, "utf8").digest("hex");

      await client.query(
        `INSERT INTO uci_cd_execution_grants
           (grant_id, token_sha256, job_id, worker_id, repository,
            pull_request_number, head_sha, lease_generation, key_id,
            policy_sha256, allowed_capabilities, issued_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13)`,
        [claims.grantId, tokenSha256, job.id, options.workerId, job.repository,
          job.pullRequestNumber, job.headSha, job.leaseGeneration, options.keyId,
          policySha256, JSON.stringify(options.allowedCapabilities),
          claims.issuedAt, claims.expiresAt]
      );

      await client.query(
        `INSERT INTO uci_cd_check_run_outbox
           (job_id, event_type, payload, created_at, available_at)
         VALUES ($1, 'job_running', jsonb_build_object('workerId', $2::text, 'leaseGeneration', $3::bigint),
                 clock_timestamp(), clock_timestamp())
         ON CONFLICT (job_id, event_type) DO UPDATE
         SET payload = EXCLUDED.payload,
             delivered_at = NULL,
             available_at = clock_timestamp(),
             locked_at = NULL,
             locked_until = NULL,
             claim_token = NULL,
             last_error_code = NULL
         WHERE uci_cd_check_run_outbox.delivered_at IS NOT NULL
            OR (uci_cd_check_run_outbox.payload->>'leaseGeneration')::bigint < $3::bigint`,
        [job.id, options.workerId, job.leaseGeneration]
      );

      await client.query("COMMIT");
      transactionOpen = false;
      return { job, grantToken, grant: claims, serverTimeAnchor: serverTimeAnchor! };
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

function validateOptions(options: WorkerDispatchOptions): void {
  if (!options || typeof options !== "object") throw new TypeError("dispatcher options are required");
  if (options.now !== undefined && typeof options.now !== "function") {
    throw new TypeError("deprecated now option must be a function when supplied");
  }
  if (typeof options.workerId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(options.workerId)) {
    throw new TypeError("workerId is malformed");
  }
  if (!Number.isSafeInteger(options.installationId) || options.installationId <= 0) {
    throw new TypeError("installationId must be a positive safe integer");
  }
  if (typeof options.keyId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(options.keyId)) {
    throw new TypeError("keyId is malformed");
  }
  if (!options.privateKey || options.privateKey.asymmetricKeyType !== "ed25519") {
    throw new TypeError("dispatcher requires an Ed25519 private key");
  }
  if (!Array.isArray(options.allowedCapabilities) || options.allowedCapabilities.length === 0 ||
      new Set(options.allowedCapabilities).size !== options.allowedCapabilities.length ||
      options.allowedCapabilities.some(capability => !(EXECUTION_CAPABILITIES as readonly string[]).includes(capability))) {
    throw new TypeError("allowedCapabilities must be a non-empty unique allowlisted capability set");
  }
  for (const [name, value, fallback, min, max] of [
    ["leaseDurationSeconds", options.leaseDurationSeconds, 120, 60, 3600],
    ["maxAttempts", options.maxAttempts, 3, 1, 20],
    ["grantTtlSeconds", options.grantTtlSeconds, 300, 30, 3600]
  ] as const) {
    const resolved = value ?? fallback;
    if (!Number.isSafeInteger(resolved) || resolved < min || resolved > max) {
      throw new TypeError(name + " is outside its allowed bounds");
    }
  }
  const leaseDuration = options.leaseDurationSeconds ?? 120;
  if (options.grantTtlSeconds !== undefined && options.grantTtlSeconds > leaseDuration) {
    throw new TypeError("grantTtlSeconds must not exceed the initial lease duration");
  }
}
