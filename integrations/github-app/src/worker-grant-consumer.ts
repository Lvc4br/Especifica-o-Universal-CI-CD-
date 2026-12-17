import {
  consumeDurableExecutionGrant,
  type DurableExecutionGrantServiceOptions
} from "./execution-grant-service.js";
import type { DispatchedWorkerJob } from "./worker-dispatcher.js";

/**
 * Creates the worker-service grant gate backed by the durable grant store.
 * The grant is cryptographically verified and atomically consumed before the
 * worker loop is allowed to invoke its untrusted execution callback.
 */
export function createDurableWorkerGrantConsumer(
  options: DurableExecutionGrantServiceOptions
): (dispatched: DispatchedWorkerJob) => Promise<boolean> {
  if (!options || !options.persistence || typeof options.resolvePublicKey !== "function") {
    throw new TypeError("durable execution grant service options are required");
  }

  return async dispatched => {
    if (!dispatched || !dispatched.job || typeof dispatched.grantToken !== "string" ||
        !dispatched.grantToken.trim()) return false;

    const result = await consumeDurableExecutionGrant(dispatched.grantToken, options);
    if (!result.accepted) return false;
    const claims = result.claims;
    const job = dispatched.job;

    // Bind the verified, single-use token to the exact object reserved by the
    // dispatcher. Never trust a detached grant or mismatched dispatch payload.
    return claims.workerId === job.leaseOwner &&
      claims.jobId === job.id &&
      claims.repository.toLowerCase() === job.repository.toLowerCase() &&
      claims.pullRequestNumber === job.pullRequestNumber &&
      claims.headSha.toLowerCase() === job.headSha.toLowerCase() &&
      claims.leaseGeneration === job.leaseGeneration &&
      dispatched.grant.grantId === claims.grantId &&
      dispatched.grant.workerId === claims.workerId &&
      dispatched.grant.jobId === claims.jobId &&
      dispatched.grant.repository.toLowerCase() === claims.repository.toLowerCase() &&
      dispatched.grant.pullRequestNumber === claims.pullRequestNumber &&
      dispatched.grant.headSha.toLowerCase() === claims.headSha.toLowerCase() &&
      dispatched.grant.leaseGeneration === claims.leaseGeneration;
  };
}
