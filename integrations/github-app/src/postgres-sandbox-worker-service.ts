import type { PostgresWorkerServiceOptions } from "./postgres-worker-service.js";
import { runPostgresWorkerService } from "./postgres-worker-service.js";
import type { IsolatedRunnerProvider, IsolatedRunnerOutcome, RunnerResourceLimits } from "./isolated-runner.js";
import { runIsolatedWorkerJob } from "./isolated-runner.js";
import type { WorkerArtifactTransport } from "./worker-http-client.js";
import type { TrustedQualityGateArtifact } from "./quality-gate-artifact.js";
import type { WorkerJobOutcome } from "./worker-service.js";
import { createWorkerArtifactFinalizer } from "./worker-artifact-finalizer.js";

export interface PostgresSandboxWorkerServiceOptions
  extends Omit<PostgresWorkerServiceOptions<IsolatedRunnerOutcome>, "execute" | "finalize"> {
  sandboxProvider: IsolatedRunnerProvider;
  resources: RunnerResourceLimits;
  artifactTransport: WorkerArtifactTransport;
  /** Trusted parser/normalizer. Raw guest output must never be promoted directly to a Quality Gate artifact. */
  buildArtifact(input: {
    job: PostgresWorkerServiceOptions<IsolatedRunnerOutcome> extends never ? never : import("./worker-dispatcher.js").DispatchedWorkerJob["job"];
    outcome: WorkerJobOutcome<IsolatedRunnerOutcome>;
  }): Promise<TrustedQualityGateArtifact>;
  artifactMaxBodyBytes?: number;
}

/**
 * Complete PostgreSQL worker-loop composition for isolated sandbox execution.
 * It verifies and consumes the durable grant, verifies the signed claims again
 * before provisioning, runs the sandbox, signs the host-built artifact, and
 * submits it to authenticated ingress for fenced PostgreSQL completion.
 *
 * The host still owns SDK credentials, pool lifecycle, public-key resolution,
 * artifact parsing policy and process supervision. No GitHub secret enters the
 * sandbox guest.
 */
export async function runPostgresSandboxWorkerService(
  options: PostgresSandboxWorkerServiceOptions
): Promise<import("./worker-service.js").WorkerServiceResult> {
  if (!options || !options.sandboxProvider || typeof options.sandboxProvider.start !== "function") {
    throw new TypeError("isolated sandbox provider is required");
  }
  if (!options.resources || typeof options.resources !== "object") {
    throw new TypeError("sandbox resource limits are required");
  }
  if (!options.artifactTransport || typeof options.artifactTransport.submit !== "function" ||
      typeof options.buildArtifact !== "function") {
    throw new TypeError("authenticated artifact transport and trusted artifact builder are required");
  }
  const {
    sandboxProvider,
    resources,
    artifactTransport,
    buildArtifact,
    artifactMaxBodyBytes,
    ...workerOptions
  } = options;
  const finalize = createWorkerArtifactFinalizer<IsolatedRunnerOutcome>({
    workerId: workerOptions.workerId,
    workerSecret: workerOptions.workerSecret,
    transport: artifactTransport,
    buildArtifact,
    ...(artifactMaxBodyBytes === undefined ? {} : { maxBodyBytes: artifactMaxBodyBytes })
  });
  return runPostgresWorkerService<IsolatedRunnerOutcome>({
    ...workerOptions,
    execute: (dispatched, signal) => runIsolatedWorkerJob({
      grantToken: dispatched.grantToken,
      grantVerification: { resolvePublicKey: workerOptions.resolvePublicKey },
      expected: {
        workerId: dispatched.grant.workerId,
        jobId: dispatched.grant.jobId,
        repository: dispatched.grant.repository,
        pullRequestNumber: dispatched.grant.pullRequestNumber,
        headSha: dispatched.grant.headSha,
        leaseGeneration: dispatched.grant.leaseGeneration,
        policySha256: dispatched.grant.policySha256,
        allowedCapabilities: dispatched.grant.allowedCapabilities
      },
      provider: sandboxProvider,
      resources,
      signal
    }),
    finalize
  });
}
