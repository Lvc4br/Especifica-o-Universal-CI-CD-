import type { PostgresWorkerServiceOptions } from "./postgres-worker-service.js";
import { runPostgresWorkerService } from "./postgres-worker-service.js";
import type { IsolatedRunnerProvider, IsolatedRunnerOutcome, RunnerResourceLimits } from "./isolated-runner.js";
import { runIsolatedWorkerJob } from "./isolated-runner.js";
import type { WorkerArtifactTransport } from "./worker-http-client.js";
import { createTrustedQualityGateArtifactBuilder } from "./quality-gate-output-parser.js";
import { createWorkerArtifactFinalizer } from "./worker-artifact-finalizer.js";

export interface PostgresSandboxWorkerServiceOptions
  extends Omit<PostgresWorkerServiceOptions<IsolatedRunnerOutcome>, "execute" | "finalize"> {
  sandboxProvider: IsolatedRunnerProvider;
  resources: RunnerResourceLimits;
  artifactTransport: WorkerArtifactTransport;
  /** Clock used for host-side gate evaluation; defaults to Date.now. */
  artifactClock?: () => number;
  artifactMaxBodyBytes?: number;
}

/**
 * Complete PostgreSQL worker-loop composition for isolated sandbox execution.
 * It verifies and consumes the durable grant, verifies the signed claims again
 * before provisioning, runs the sandbox, evaluates guest diagnostics against
 * the grant-bound host policy, signs the trusted artifact, and submits it to
 * authenticated ingress for fenced PostgreSQL completion.
 *
 * The host still owns SDK credentials, pool lifecycle, public-key resolution
 * and process supervision. No GitHub secret or gate policy enters the guest.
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
  if (!options.artifactTransport || typeof options.artifactTransport.submit !== "function") {
    throw new TypeError("authenticated artifact transport is required");
  }
  if (options.artifactClock !== undefined && typeof options.artifactClock !== "function") {
    throw new TypeError("artifactClock must be a function");
  }
  const {
    sandboxProvider,
    resources,
    artifactTransport,
    artifactClock,
    artifactMaxBodyBytes,
    ...workerOptions
  } = options;
  const buildArtifact = createTrustedQualityGateArtifactBuilder({
    executionPolicy: workerOptions.dispatch.policy,
    ...(artifactClock ? { now: artifactClock } : {})
  });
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
