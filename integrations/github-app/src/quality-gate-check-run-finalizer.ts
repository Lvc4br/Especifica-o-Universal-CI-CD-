import type { PgPoolLike } from "./postgres-store.js";
import type { PipelineJob } from "./orchestration.js";
import { validateTrustedQualityGateArtifact } from "./quality-gate-artifact.js";
import type { TrustedQualityGateArtifact } from "./quality-gate-artifact.js";
import { buildQualityGateCheckRunOutput } from "./quality-gate-check-run.js";
import type { CheckRunPublisher, RemoteCheckRun } from "./check-run-publisher.js";

export interface StoredQualityGateResult {
  job: PipelineJob;
  leaseOwner: string;
  leaseGeneration: number;
  artifact: TrustedQualityGateArtifact;
}

export interface QualityGateResultReader {
  getTerminalResult(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
  }): Promise<StoredQualityGateResult | undefined>;
}

export class PostgresQualityGateResultReader implements QualityGateResultReader {
  constructor(private readonly pool: PgPoolLike) {}

  async getTerminalResult(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
  }): Promise<StoredQualityGateResult | undefined> {
    if (!input || typeof input.jobId !== "string" || !input.jobId.trim() ||
        typeof input.workerId !== "string" || !input.workerId.trim() ||
        !Number.isSafeInteger(input.leaseGeneration) || input.leaseGeneration < 1) {
      throw new TypeError("job ID, worker identity and positive lease generation are required");
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query<Record<string, unknown>>(
        `SELECT job.id, job.repository, job.pull_request_number, job.head_sha,
                job.state, job.check_run_id, job.created_at, job.updated_at,
                artifact.lease_owner, artifact.lease_generation, artifact.artifact
         FROM uci_cd_jobs AS job
         INNER JOIN uci_cd_quality_gate_artifacts AS artifact
           ON artifact.job_id = job.id
         WHERE job.id = $1
           AND job.state IN ('success', 'failure')
           AND artifact.lease_owner = $2
           AND artifact.lease_generation = $3
           AND artifact.terminal_state = job.state
         LIMIT 1`,
        [input.jobId, input.workerId, input.leaseGeneration]
      );
      const row = result.rows[0];
      if (!row) return undefined;
      const artifact = typeof row.artifact === "string"
        ? JSON.parse(row.artifact)
        : row.artifact;
      if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
        throw new TypeError("Persisted Quality Gate artifact is malformed");
      }
      const job: PipelineJob = {
        id: String(row.id),
        repository: String(row.repository),
        pullRequestNumber: Number(row.pull_request_number),
        headSha: String(row.head_sha).trim(),
        state: row.state as "success" | "failure",
        ...(row.check_run_id == null ? {} : { checkRunId: Number(row.check_run_id) }),
        createdAt: new Date(String(row.created_at)).toISOString(),
        updatedAt: new Date(String(row.updated_at)).toISOString()
      };
      return {
        job,
        leaseOwner: String(row.lease_owner),
        leaseGeneration: Number(row.lease_generation),
        artifact: artifact as TrustedQualityGateArtifact
      };
    } finally {
      client.release();
    }
  }
}

export interface QualityGateCheckRunFinalizerOptions {
  reader: QualityGateResultReader;
  publisher: CheckRunPublisher;
  currentHead: {
    getCurrentHeadSha(input: { repository: string; pullRequestNumber: number }): Promise<string | undefined>;
  };
  installationId: number;
  repositoryId: number;
  now?: () => Date;
}

export type QualityGateCheckRunFinalization =
  | { status: "published"; checkRun: RemoteCheckRun }
  | { status: "superseded" }
  | { status: "not-ready" };

/**
 * Publishes only a terminal artifact already committed by the fenced worker
 * ingress transaction. The GitHub Check Run publisher adds cross-process
 * serialization, authorization and remote-create reconciliation.
 */
export async function publishStoredQualityGateResult(
  input: { jobId: string; workerId: string; leaseGeneration: number },
  options: QualityGateCheckRunFinalizerOptions
): Promise<QualityGateCheckRunFinalization> {
  if (!options || !options.reader || !options.publisher || !options.currentHead ||
      !Number.isSafeInteger(options.installationId) || options.installationId <= 0 ||
      !Number.isSafeInteger(options.repositoryId) || options.repositoryId <= 0) {
    throw new TypeError("Quality Gate finalizer dependencies are invalid");
  }
  const stored = await options.reader.getTerminalResult(input);
  if (!stored) return { status: "not-ready" };
  if (stored.job.state !== "success" && stored.job.state !== "failure") {
    return { status: "not-ready" };
  }
  if (stored.job.id !== input.jobId ||
      stored.leaseOwner !== input.workerId ||
      stored.leaseGeneration !== input.leaseGeneration) {
    throw new Error("Persisted Quality Gate artifact does not match the terminal fenced job");
  }
  const validation = validateTrustedQualityGateArtifact(stored.artifact, {
    job: {
      id: stored.job.id,
      repository: stored.job.repository,
      pullRequestNumber: stored.job.pullRequestNumber,
      headSha: stored.job.headSha,
      leaseOwner: stored.leaseOwner,
      leaseGeneration: stored.leaseGeneration
    },
    terminalState: stored.job.state
  });
  if (!validation.valid || !validation.artifact) {
    throw new Error("Persisted Quality Gate artifact failed validation: " + validation.issues.join("; "));
  }

  const currentHeadSha = await options.currentHead.getCurrentHeadSha({
    repository: stored.job.repository,
    pullRequestNumber: stored.job.pullRequestNumber
  });
  if (!currentHeadSha || currentHeadSha.toLowerCase() !== stored.job.headSha.toLowerCase()) {
    return { status: "superseded" };
  }

  const now = (options.now ?? (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("finalizer clock must return a valid Date");
  }
  const output = buildQualityGateCheckRunOutput({
    gate: validation.artifact.gate,
    diagnostics: validation.artifact.diagnostics
  });
  const checkRun = await options.publisher.publish({
    job: stored.job,
    installationId: options.installationId,
    repositoryId: options.repositoryId,
    currentHeadSha,
    now: now.toISOString(),
    workerId: stored.leaseOwner,
    leaseGeneration: stored.leaseGeneration,
    qualityGate: {
      passed: validation.artifact.gate.passed,
      output
    }
  });
  return { status: "published", checkRun };
}
