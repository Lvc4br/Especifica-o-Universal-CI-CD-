import { signWorkerArtifactRequest } from "./worker-artifact-client.js";
import type { DispatchedWorkerJob } from "./worker-dispatcher.js";
import type { WorkerJobOutcome } from "./worker-service.js";
import type { WorkerArtifactTransport } from "./worker-http-client.js";
import type { TrustedQualityGateArtifact } from "./quality-gate-artifact.js";

export class WorkerArtifactNotAcceptedError extends Error {
  constructor(readonly status: "stale" | "replay" | "superseded") {
    super("Control plane did not accept the worker artifact (" + status + ")");
    this.name = "WorkerArtifactNotAcceptedError";
  }
}

export interface WorkerArtifactFinalizerOptions<T> {
  workerId: string;
  workerSecret: string;
  transport: WorkerArtifactTransport;
  /** Trusted host-side adapter; must normalize and validate guest output before constructing the artifact. */
  buildArtifact(input: {
    grant: DispatchedWorkerJob["grant"];
    job: DispatchedWorkerJob["job"];
    outcome: WorkerJobOutcome<T>;
  }): Promise<TrustedQualityGateArtifact>;
  now?: () => number;
  maxBodyBytes?: number;
}

/**
 * Builds, binds, signs and submits a terminal artifact through authenticated
 * ingress. The guest never receives the HMAC secret. The builder is explicit
 * because raw sandbox output is not itself a trusted Quality Gate artifact.
 */
export function createWorkerArtifactFinalizer<T>(
  options: WorkerArtifactFinalizerOptions<T>
): (job: DispatchedWorkerJob, outcome: WorkerJobOutcome<T>) => Promise<void> {
  if (!options || typeof options.workerId !== "string" || !options.workerId.trim() ||
      typeof options.workerSecret !== "string" || options.workerSecret.length < 32 ||
      !options.transport || typeof options.transport.submit !== "function" ||
      typeof options.buildArtifact !== "function") {
    throw new TypeError("worker artifact finalizer requires identity, secret, transport and trusted artifact builder");
  }
  if (options.now !== undefined && typeof options.now !== "function") {
    throw new TypeError("artifact finalizer clock must be a function");
  }
  return async (dispatched, outcome) => {
    const job = dispatched?.job;
    if (!job || job.leaseOwner !== options.workerId ||
        !Number.isSafeInteger(job.leaseGeneration) || job.leaseGeneration < 1) {
      throw new TypeError("artifact finalizer received a job outside this worker's lease");
    }
    const artifact = await options.buildArtifact({ grant: dispatched.grant, job, outcome });
    if (!artifact || artifact.provenance?.jobId !== job.id ||
        artifact.provenance.repository?.toLowerCase() !== job.repository.toLowerCase() ||
        artifact.provenance.pullRequestNumber !== job.pullRequestNumber ||
        artifact.provenance.headSha?.toLowerCase() !== job.headSha.toLowerCase() ||
        artifact.provenance.leaseOwner !== options.workerId ||
        artifact.provenance.leaseGeneration !== job.leaseGeneration ||
        typeof artifact.gate?.passed !== "boolean") {
      throw new TypeError("trusted artifact builder returned provenance that does not match the active lease");
    }
    const terminalState = artifact.gate.passed ? "success" : "failure";
    const rawBody = Buffer.from(JSON.stringify({
      schemaVersion: "1.0",
      jobId: job.id,
      leaseGeneration: job.leaseGeneration,
      terminalState,
      artifact
    }), "utf8");
    const signed = signWorkerArtifactRequest({
      workerId: options.workerId,
      secret: options.workerSecret,
      rawBody,
      ...(options.now ? { now: options.now } : {}),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes })
    });
    const status = await options.transport.submit(signed);
    if (status === "stale" || status === "replay" || status === "superseded") {
      throw new WorkerArtifactNotAcceptedError(status);
    }
    if (status !== "accepted" && status !== "duplicate") {
      throw new Error("Worker artifact transport returned an unsupported status");
    }
  };
}
