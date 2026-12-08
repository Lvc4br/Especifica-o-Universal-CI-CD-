# Trusted GitHub App Worker Ingress

## Status

Architecture decision record for the trusted worker integration. The repository now has framework-neutral artifact ingress, a Fetch API adapter, atomic nonce/artifact/lease acceptance, signed execution grants and a PostgreSQL-backed grant lifecycle (issue, one-time consume and revoke). It still does not register a production route, provision an isolated runner, execute repository code or publish GitHub Check Runs automatically.

## Current foundation

The repository already contains:

- Durable webhook delivery deduplication and PR-head job enqueueing.
- PostgreSQL job leases with monotonically increasing fencing generations.
- Lease renewal and terminal completion guarded by worker identity and generation.
- A strict `TrustedQualityGateArtifact` validator bound to repository, PR, head SHA, job ID, lease owner and generation.
- A pure Quality Gate → Check Run formatter and an idempotent publisher with durable publication locking and stale-head safeguards.

The authenticated framework-neutral worker ingress, Fetch API adapter, HMAC replay protection, atomic artifact acceptance and durable grant lifecycle are implemented as primitives. The remaining components are production route registration, worker orchestration and the isolated execution worker; these primitives do not establish that a trusted runner produced diagnostics until the runner boundary exists.

## Trust boundaries

1. **GitHub webhook ingress**: Probot verifies GitHub's webhook signature. The app validates event shape, records the delivery idempotently and enqueues a job.
2. **Control plane**: owns job state, lease generation, worker identities, replay protection, trusted artifact persistence, current PR-head checks and Check Run publication. It must not execute pull-request code.
3. **Execution worker**: claims a job, obtains a narrowly scoped execution grant, starts a fresh isolated runner, executes only the policy-approved plan, collects engine output outside the checkout's writable area, and submits a final artifact.
4. **Untrusted checkout**: all pull-request files, scripts, build hooks, package lifecycle hooks, generated reports and environment-controlled output are untrusted. A report file created or modified by the checkout is evidence to inspect, not proof of what the trusted runner executed.

The worker must not run on the Probot web process. A Vercel deployment may host the control-plane API, but it must not be treated as a sandbox for arbitrary PR execution. The execution provider remains an explicit deployment decision; no provider is assumed or configured by this ADR.

## Worker authentication protocol

Use a per-worker HMAC-SHA256 credential for the first implementation, with credentials held only by the control plane and the worker's secret manager.

Each request must include:

- A stable worker identifier.
- A UTC Unix timestamp in seconds.
- A cryptographically random nonce (at least 128 bits).
- A signature over a canonical request string.

Canonical request:

```text
UCI-WORKER-V1
{HTTP_METHOD}
{CANONICAL_PATH}
{TIMESTAMP}
{NONCE}
{SHA256_HEX_OF_EXACT_RAW_BODY}
```

The signature is the hexadecimal HMAC-SHA256 of the UTF-8 canonical request, using the worker's active secret. The worker identifier is not embedded in the signature string; it selects the credential whose HMAC is then verified. The server must compare signatures in constant time and reject malformed encodings before comparison.

Required controls:

- Enforce a short timestamp window (initial target: ±5 minutes) using the control-plane clock.
- Enforce a strict request-body size limit before JSON parsing.
- Define one canonical pathname: reject query strings, fragments, percent-encoded paths, backslashes, repeated slashes and `.`/`..` segments so reverse proxies and application routers cannot normalize the signed path differently.
- Reject unknown, disabled or revoked worker IDs.
- Store each nonce durably with worker ID and timestamp; uniqueness must be enforced in the database.
- Consume the nonce and accept the corresponding state change in one database transaction. A replay or transaction retry must not create a second artifact or terminal transition.
- Support secret rotation with a bounded overlap window; never log secrets, signatures or raw authorization headers.
- Require TLS. HMAC authenticates the worker; it does not encrypt transport.

The nonce table and artifact persistence must be durable across app instances. An in-memory replay cache is insufficient.

## Lease and execution protocol

1. Worker claims the next eligible job using the existing lease store. The returned `leaseGeneration` is a fencing token.
2. Control plane issues an Ed25519-signed execution grant bound to worker ID, job ID, repository, PR number, exact head SHA, lease generation, allowlisted capabilities, policy digest and short expiry. PostgreSQL locks and rechecks the exact active lease in the same transaction that records the grant ID and token digest. The bearer token is not stored; the worker verifies it with a public key, and the private signing key never leaves the control plane.
3. Before starting the checkout, the worker presents the grant for one-time consumption. The control plane verifies the signature against the durable record and atomically consumes it only if the same fenced lease remains active. Unused grants can be revoked durably.
4. Worker verifies the consumed grant and checks out the exact SHA in a newly created, isolated, ephemeral runner.
5. Runner executes only the approved plan. No write token, installation token or long-lived control-plane secret is exposed to repository processes.
6. The trusted runner wrapper collects exit states and normalized diagnostics through its own control channel. It must not simply read a PR-writable artifact and call it authoritative.
7. Worker renews the lease while execution is active. Every renewal and completion is conditional on worker ID, lease generation and an unexpired lease.
8. Worker submits one terminal artifact with provenance matching the leased job and grant.
9. Control plane verifies the HMAC over exact raw request bytes with `verifyWorkerRequest`, parses and validates the artifact against the leased job, then calls `persistQualityGateArtifactAndCompleteWithNonce`. That single PostgreSQL transaction consumes the nonce, rechecks the active lease/fencing generation, stores the artifact under (job ID, lease generation) with a unique run ID and payload digest, and completes the job. A replay returns `replay`; a stale lease rolls back nonce consumption and returns `stale`; an identical artifact retry with a fresh nonce returns `duplicate`.
10. Before publication, control plane asks GitHub for the current PR head and confirms it still equals the job SHA. It then calls the existing publisher with the persisted validated artifact and rechecks durable authorization under the publication lock.
11. If the lease expired, generation changed, job is already terminal, artifact was already accepted, or PR head moved, reject or mark the result superseded. Never publish an old result as the current PR result.

A stale worker must not be able to complete a job, renew a lease, persist an artifact or publish a Check Run after a newer lease generation has been issued.

## Artifact acceptance invariants

The existing validator checks artifact shape and binds its provenance to a leased job. The ingress transaction must additionally guarantee:

- The authenticated worker ID equals `provenance.leaseOwner`.
- The durable job is still `running`, its lease is unexpired, and owner/generation match exactly.
- Repository, PR number and head SHA match the immutable queued job.
- The artifact run ID has not already been accepted for that job generation.
- Terminal state and Quality Gate decision agree.
- The artifact is stored by the control plane, not referenced from a PR-controlled path or URL.
- Current PR head is checked again before Check Run publication.

Metadata validation is not cryptographic provenance by itself. HMAC authenticates the submitting worker; the worker's trusted runner boundary is what must establish that the diagnostics and gate result came from the approved execution. If a worker merely forwards a report generated by untrusted project code, the artifact remains untrusted.

## Persistence model

Implemented in migration `004_quality_gate_artifacts.sql`: a durable artifact table with unique `(job_id, lease_generation)` and `(job_id, run_id)` constraints, payload digest, terminal state, worker identity, JSONB artifact and receipt timestamp. `PostgresJobLeaseStore.persistQualityGateArtifactAndComplete` calculates the artifact digest and atomically updates the job's terminal state and inserts the artifact, guarded by current owner, generation, repository, PR, SHA and unexpired lease. Identical retries return duplicate; conflicting artifacts reject; a stale lease returns stale. The caller must validate the artifact first. This storage primitive does not yet join nonce consumption in the same transaction.

The current persistence model also includes migration `005_execution_grants.sql`: immutable grant IDs, exact bearer-token SHA-256 digests, worker/job/repository/PR/head/lease binding, signing key ID, policy digest, capability set, expiry, revocation and one-time consumption. The bearer token and private key are never stored. Issuance and consumption both lock and recheck the active fenced job lease using PostgreSQL's wall clock. Worker identity/credential registry and append-only operational audit remain future persistence work.

A later migration should introduce, at minimum:

- Worker identities and active/previous credential key identifiers (never store plaintext secrets).
- Durable nonce/replay records with a unique (worker ID, nonce) constraint and expiry cleanup.
- Immutable execution grants or grant digests, bound to job ID and lease generation.
- Trusted Quality Gate artifacts with unique (job ID, lease generation, run ID), payload digest, schema version, received timestamp and validated state.
- An append-only audit trail for claim, renewal, artifact acceptance/rejection, terminal completion and publication outcomes.

The artifact insert, nonce consumption and final lease/generation check are now atomic in `PostgresJobLeaseStore.persistQualityGateArtifactAndCompleteWithNonce`. The framework-neutral `acceptWorkerQualityGateArtifact` service verifies raw-byte HMAC, parses strict JSON, reloads the active fenced lease, validates artifact provenance and checks the current PR head before invoking that transaction. The original `persistQualityGateArtifactAndComplete` remains available for trusted internal callers that already enforce replay protection elsewhere. The combined method rolls back nonce consumption if the lease is stale or artifact persistence fails. Avoid holding a database transaction open while calling GitHub; use a persisted outbox/reconciliation state for remote publication.

## Failure and retry behavior

- Invalid authentication, timestamp, nonce, schema, provenance or lease: reject without changing job state.
- Duplicate nonce: reject as replay.
- Duplicate artifact key with identical digest: return an idempotent duplicate result; with a different digest: raise an integrity incident.
- Worker crash or lease expiry: allow a new lease generation according to the existing retry policy; previous generation is fenced out.
- PR head changes during execution: cancel/supersede the old job and do not publish its result as current.
- GitHub API or database transient failure: retain durable state and reconcile idempotently; do not claim publication succeeded before GitHub confirms it.

## Implementation sequence

1. Add shared canonicalization/signature verification tests (valid signature, altered body/path/method, malformed hex, timestamp skew, unknown worker, nonce replay).
2. [x] Add the PostgreSQL nonce table and transaction-backed nonce-store adapter with duplicate-consumption and rollback tests.
3. [x] Add durable Quality Gate artifact storage and an atomic transaction that commits the artifact with the fenced terminal job transition; cover stale lease, duplicate/conflicting retries and rollback.
4. [x] Add framework-neutral artifact ingress: verify HMAC over raw bytes, parse strict UTF-8 JSON, validate the active lease/artifact/current PR head, then atomically consume nonce + persist artifact + complete the fenced lease.
5. [x] Add a Fetch API HTTP adapter with raw-body preservation, streamed body limits, canonical-path checks, HTTPS-at-host requirement and generic error responses; route registration remains deployment wiring.
6. [x] Add exact-byte worker request signer and Ed25519 execution-grant issue/verify contract; cover signature integrity, key lookup/rotation seam, expiry, capability allowlist and lease fencing. Durable grant issuance/revocation remains deployment integration.
7. Choose and configure an isolated ephemeral execution provider. Verify no credentials are reachable by PR-controlled processes.
8. Wire the persisted artifact to the existing Check Run publisher behind a feature flag, with a fresh current-head check immediately before publication.
9. Review GitHub App `Checks: write` permission separately and obtain explicit approval before changing the App registration or enabling publication.

## Explicitly out of scope for this design step

- Selecting or provisioning a runner provider.
- Enabling `Checks: write` or any other GitHub write permission.
- Creating live Check Runs.
- Executing PR code in Vercel, the Probot process, or a persistent host.
- Treating uploaded artifacts, PR comments, workflow outputs or checkout files as trusted execution proof.
- Changing `main`, merging the current draft PR, or enabling automatic deployment.


## Signed execution grant primitive

Implemented in \`src/execution-grant.ts\`:

- Ed25519 asymmetric signatures: the control plane retains the private signing key and the worker receives only a public-key resolver. A compromised worker cannot mint grants.
- Exact binding to worker ID, durable job ID, repository, PR number, full head SHA and lease-generation fencing token.
- Binds a SHA-256 policy digest and a sorted, duplicate-free capability allowlist. The first grant version permits only lint, code-analysis, build, test and security; it deliberately excludes delivery and arbitrary commands.
- Short bounded lifetime (30 seconds to one hour; 5 minutes by default), issue/expiry checks, key ID for public-key rotation and a random 128-bit grant ID.
- Strict compact-token encoding, exact claim set and signature verification; tests cover tampering, unknown keys, stale generation, moved head, expiry, future issuance, capability escalation and key type.

This is a cryptographic contract, not yet a durable grant service. The caller must load the current active lease and approved policy before issuing a grant, and the worker must verify the grant before starting any checkout-controlled process. Durable one-time grant records/revocation, actual worker provisioning and sandbox enforcement remain pending.
- Verification also requires the caller-supplied approved policy digest and exact capability set to match the signed claims; a valid signature cannot silently broaden the worker's approved plan.

## Durable execution grant storage

Migration `005_execution_grants.sql` creates `uci_cd_execution_grants`. It stores the grant ID, SHA-256 digest of the exact bearer token, worker/job/repository/PR/head/lease binding, signing key ID, policy digest, capability list and lifecycle timestamps. It never stores the signed token or private key.

`PostgresExecutionGrantStore.persistIfLeaseActive` uses a transaction and row lock to verify the job is still running under the exact worker and fencing generation, with matching repository/PR/head and an unexpired lease according to PostgreSQL's wall clock. `consumeGrant` locks the grant and job, verifies the stored token digest and bindings, then marks the grant consumed exactly once. `revokeGrant` durably revokes an unused grant.

The service is not yet wired to a worker queue or HTTP route. The deployment still needs key management/rotation, a trusted worker transport, lease renewal orchestration, isolated ephemeral compute and end-to-end tests.
