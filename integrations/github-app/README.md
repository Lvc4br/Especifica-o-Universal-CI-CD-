# Universal CI/CD GitHub App

## Runtime and dependencies

The GitHub App uses Probot 14.3.x as a native ESM application. Its runtime requires Node.js `^20.18.1 || >=22`.

The Probot 14 dependency line replaces the older Probot 13 / `@probot/pino@3` chain. That older chain pulled `@sentry/node@8` and vulnerable OpenTelemetry 1.x packages into the application dependency tree. Probot 14 uses `@probot/pino@5`, which no longer installs Sentry as a production dependency. Keep the workspace lockfile in sync with the root manifest and verify the complete monorepo with `npm audit --workspaces --include-workspace-root`.

## Hosted deployment

See [HOSTED_DEPLOYMENT.md](./HOSTED_DEPLOYMENT.md) for the proposed process topology, host-owned dependencies, configuration contract, startup/shutdown order and release gates. It is a deployment specification, not a claim that a hosted service or credentials are configured.

## Current behavior and activation boundary

The default module entry point in `src/index.ts` remains passive and only logs the observed `pull_request.opened`, `pull_request.synchronize`, and `installation.created` events. It is intentionally not a production deployment entry point.

The library also exports opt-in compositions:

- `createPostgresGitHubApp` connects Probot-verified pull-request and installation webhooks to the PostgreSQL orchestration store and installation/repository registry.
- `runPostgresWorkerService` composes PostgreSQL dispatch, one-use execution-grant consumption, and the HTTPS heartbeat transport for one worker process. Its dispatcher requires an explicit `installationId` and claims/retries jobs only when the repository has exactly one active registry link and that link belongs to the worker's installation.
- `runPostgresInstallationCheckRunOutboxWorker` composes the PostgreSQL outbox, installation/repository registry, durable Check Run publisher, and an installation-scoped authenticated API client.
- `createProbotPostgresInstallationCheckRunOutbox` now supplies the missing Probot-backed installation token minter and token-authenticated Octokit client factory, while keeping the process scoped to one installation. Installation REST calls have a 30-second Octokit request timeout (covering repository/PR lookups and Check Run API calls); ambiguous Check Run create requests remain non-retried and are recovered by external ID. The host still owns Probot construction, pool lifecycle and the polling loop.
- The Check Run outbox poll loop is sequential. Its `onBatch` and `onError` callbacks are best-effort observability hooks: callback failures are isolated and cannot stop queue processing or rewrite delivery counters.
- `handleWorkerHttpRequest` exposes the worker heartbeat and artifact routes as a Fetch handler for a deployment adapter.
- `createGitHubVercelSandboxProvider` and `createVercelSandboxApprovedExecutor` compose trusted GitHub source resolution with an ephemeral, deny-network sandbox and a fixed image-owned runner entrypoint.

These are composable library entry points, not an automatically running hosted service. The host must still provide and supervise the Probot process, PostgreSQL pool and migrations, HTTPS route registration, worker identity and signing/HMAC keys, public-key resolution, sandbox image digest, execution/finalization callbacks, shutdown handling, and deployment configuration. The outbox can use `createProbotPostgresInstallationCheckRunOutbox` to obtain its installation token minter and authenticated Octokit client from the configured Probot instance; the host must still run the returned processor under the supervised outbox polling loop. Do not infer that any of these resources is configured merely because a factory exists.

Probot's webhook adapter is responsible for validating GitHub webhook signatures. Keep the webhook secret configured through the deployment secret manager; never commit it or log it. No repository code is executed in the Probot web process.

### Repository authorization and selection

The durable repository registry is authoritative only from GitHub installation lifecycle events: `installation.created`, `installation_repositories.added`, `installation_repositories.removed`, and `installation.deleted`. Before enqueueing, Probot verifies the exact installation ID, repository ID and full name against one unambiguous active registry link. Pull-request deliveries **must never activate or recreate** a repository-to-installation link. A delayed or replayed PR webhook after removal is ignored and cannot enqueue work. Removing repositories, uninstalling the App, or suspending an installation atomically deactivates the affected links, cancels queued/running jobs for those repositories, and revokes their unconsumed grants; a running worker then receives a stale heartbeat and must terminate its sandbox. The outbox resolver and worker dispatcher both fail closed when the registry link is missing, inactive, or ambiguous.

For a friend beta, instruct each owner to install the GitHub App with **Only select repositories** and select a disposable test repository. Do not infer authorization from a repository name, a PR event, public visibility, or a previously observed installation. Repository removal/uninstallation must take effect through the corresponding installation webhook before any later token minting or source checkout can be authorized.

## Check Run foundation

`src/check-runs.ts` exposes a pure payload builder for a future queued Check Run. It validates the full 40-character commit SHA and positive safe-integer identifiers, normalizes the SHA, and generates a deterministic correlation identifier.

`src/check-run-lifecycle.ts` projects persisted job states into Check Run update payloads: queued, in progress, success, failure, and cancellation. It detects when the PR head SHA has moved and projects the older check as cancelled/superseded. It validates timestamps and SHA values and never publishes secrets or raw execution logs. These are pure payload builders only; they do not call GitHub. A caller must verify the current job lease before publishing a running or terminal state.

The helper intentionally does not call the GitHub API. Before wiring it into webhook handlers, the integration must have:

1. A durable storage adapter implementing the atomic delivery-and-job transaction described below.
2. A trusted execution provider using isolated, ephemeral runners.
3. A GitHub API publisher with durable reconciliation/idempotency for Check Run creation, updates, and stale head SHAs.
4. Explicit GitHub App permission review. Add `checks: write` only when Check Run creation is enabled.

## Injectable Check Run publisher (not wired)

`src/check-run-publisher.ts` adds a transport-injected publisher core. It:
- Authorizes each publication through a caller-supplied policy; running/terminal updates must validate current lease ownership and fencing generation.
- Serializes publication by repository + PR + head SHA through a durable store lock.
- Recovers a Check Run by its deterministic `external_id` before attempting creation when the local ID is absent.
- Persisting the returned remote ID before update allows a later retry to reconcile after a local persistence failure.
- Reads the existing Check Run before updating and refuses to mutate a completed Check Run.
- Depends on an injected transport whose `findByExternalId` implementation must paginate all matching Check Runs.

This is not wired into the Probot runtime. The GitHub App still must not receive `checks: write` until a separate permission review and explicit activation. The store's publication lock must be durable and cross-process; an in-memory mutex is not sufficient for production.

### GitHub Checks API transport (injected, not wired)

`src/github-check-run-http-transport.ts` implements the publisher transport against an injected Octokit-compatible client:
- Uses the Checks API list/create/get/update endpoints and splits validated `owner/repository` names.
- Uses explicit bounded page-by-page pagination (`per_page: 100`) and scans every page when recovering a Check Run by exact name, `external_id`, and head SHA. If more than one exact match exists, it fails closed rather than selecting an arbitrary remote run or creating another.
- Validates API response shape, positive Check Run IDs, completed conclusions, and repository identifiers before returning data to the publisher.
- Leaves API errors intact so callers can inspect HTTP status and response headers (including rate-limit metadata).

The host must inject an authenticated Octokit client configured for the intended GitHub App installation and bounded request timeouts. The retry policy defaults to three attempts with capped exponential delays for safe operations; callers can inject a clock and sleep function for deterministic tests. If a server-directed `Retry-After` exceeds the configured delay bound, the adapter surfaces the original error instead of retrying early. This adapter does not mint tokens, configure permissions, or register webhooks. The adapter tests use a fake client; they do not make live GitHub API calls.

### PostgreSQL publication store

`src/check-run-publication-store.ts` provides a PostgreSQL implementation for the publisher's persistence contract:
- Uses a session-level advisory lock keyed by repository + PR + head SHA, held across the remote API callback to serialize multiple app processes.
- Persists the Check Run ID in the existing `uci_cd_jobs.check_run_id` column.
- Refuses to replace a different Check Run ID already associated with the job.
- Validates stored and incoming IDs.

The lock retains one pooled connection while the GitHub request is in progress. Size the pool accordingly and configure bounded connection acquisition/timeouts in the host application. A lost database session releases the PostgreSQL advisory lock automatically. The injected transport remains responsible for API pagination, rate limits, authentication, and response validation; it is not implemented or wired here.

## Security boundary

Never execute code from a pull request in the GitHub App web process. Do not check out or run untrusted PR content on a persistent application host. The future runner must be isolated and must receive only short-lived, narrowly scoped credentials.

AI remains optional and cannot approve execution or initiate deployment.

## GitHub App registration: minimum permissions

For the currently implemented passive webhook listeners, configure the GitHub App with the following minimum repository permissions and event subscriptions:

| Setting | Minimum | Reason |
| --- | --- | --- |
| Metadata | Read-only (GitHub default) | Repository metadata included in webhook context |
| Pull requests | Read-only | Required to subscribe to the `pull_request` webhook event |
| Webhook events | `pull_request` | The app listens to `opened` and `synchronize` actions |
| Installation events | `installation` / `created` | Observes app installation creation; this is an app-level event |

Do not grant `Checks: write`, `Contents: write`, `Actions: write`, Administration, or other write permissions for this milestone. The current handlers only log event metadata and do not call write APIs. Reassess permissions in a separate reviewed change before enabling Check Run creation or any repository mutation. GitHub may require existing installations to approve permission increases.

This table describes the permissions required by the current code, not a claim about the settings of any already-registered GitHub App. Verify the actual registration and installation configuration in GitHub before deployment.

## Atomic orchestration storage contract

`src/orchestration.ts` now requires the storage adapter to implement
`enqueueDeliveryAndJob(record, job)` as one atomic transaction. The adapter must:

1. Enforce a unique constraint on the webhook delivery ID.
2. Enforce a unique constraint on the deterministic job ID (repository, PR number, head SHA).
3. Insert the delivery claim and the queued job in the same database transaction.
4. Return `duplicate-delivery` when the delivery ID already exists.
5. When a new delivery refers to an already-known PR head, persist that delivery claim and return `duplicate-job`.
6. Roll back both writes if the transaction fails; never leave a delivery claimed without the corresponding job when the job insert was expected to succeed.

The orchestration layer maps these outcomes to `accepted`, `duplicate`, and `stale`. The PostgreSQL adapter implementing this contract is described below. The orchestration unit tests still use an in-memory transactional stub; PostgreSQL adapter tests use a deterministic client stub and do not prove database durability, crash recovery, or cross-process concurrency.

## PostgreSQL storage adapter

`src/postgres-store.ts` implements the atomic enqueue contract using an injected pool/client interface compatible with node-postgres. The GitHub App workspace does not create or own a database pool: the deployment composition root must supply a correctly configured pool, including TLS, connection limits, timeouts, and secret loading.

Before using the adapter, apply `migrations/001_orchestration.sql` to the target PostgreSQL database. The migration creates delivery and job tables, uniqueness constraints, and queue/PR lookup indexes. Migrations are intentionally not executed automatically by the webhook process.

The adapter performs one transaction:

1. Begin.
2. Insert the webhook delivery using its unique delivery ID.
3. If the delivery already exists, compare the stored payload digest. Matching digest returns `duplicate-delivery`; a different digest is treated as an integrity error.
4. Insert the job with a unique repository + PR number + head SHA constraint.
5. Commit both writes. If the job already exists, the new delivery claim is still committed and the result is `duplicate-job`.
6. Roll back on any transaction error and always release the checked-out client.

The automated adapter tests use a deterministic PostgreSQL client stub to verify SQL ordering, commit/rollback behavior, duplicate paths, and client release. A separate integration suite runs when `DATABASE_URL` is configured: it applies the migration to a disposable database and checks delivery replay, concurrent enqueue across eight connections, rollback of the delivery claim after a constraint failure, and digest mismatch handling. The Monorepo CI provisions PostgreSQL 16 for this suite. Crash/restart and process-level recovery testing remain future work.


## Durable worker leases and crash recovery

`src/lease-store.ts` adds a PostgreSQL lease adapter. Apply `migrations/002_job_leases.sql` after `001_orchestration.sql`. The migration adds:

- `lease_owner` and `lease_expires_at` for time-bounded worker ownership.
- `lease_generation` as a monotonically increasing fencing token.
- `attempt_count` to bound automatic recovery attempts.
- `last_error_code` for non-sensitive operational classification.

`PostgresJobLeaseStore.claimNextQueuedJob` claims one queued or expired running job in a transaction using `FOR UPDATE SKIP LOCKED`. An expired lease can be reclaimed by another worker. When the attempt limit is reached, an expired job becomes terminal `failure` with `last_error_code = 'lease_expired'`.

Renewal and completion require the current worker ID, current fencing token, running state, and an unexpired lease. A previous worker cannot renew or finish a job after another worker has reclaimed it. `completeJob` only records a terminal state; it does not execute code or contact GitHub.

The PostgreSQL 16 integration suite covers initial claim, concurrent workers, lease expiry and reassignment, stale-owner rejection, and retry exhaustion. The CI provisions PostgreSQL 16 and runs these tests alongside the existing atomic enqueue suite.

This is persistence and coordination only. It does not start workers, execute pull-request code, create Check Runs, or authorize deployment. Clock values are supplied by the caller; production workers must use a synchronized clock and a bounded lease duration.


### Installation token provider (injected, not wired)

`src/installation-token-provider.ts` provides an in-memory, per-installation cache for short-lived installation access tokens. The host injects the token minter; this module does not read the App private key, environment variables, filesystem, or secret manager, and it never persists or logs token values. Concurrent requests for the same installation share one mint operation. Tokens are refreshed inside a configurable expiry safety window (60 seconds by default), and callers can invalidate one installation or clear the cache during shutdown. Invalid installation IDs, malformed grants, and expired/nearly-expired tokens are rejected. The deployment host remains responsible for obtaining the App private key from a secret manager, validating installation ownership, enforcing bounded network timeouts, and requesting only reviewed permissions. No real credentials or additional GitHub permissions are included in this change.


### Installation token invalidation fencing

The in-memory installation token cache treats `invalidate(installationId)` and `clear()` as fencing boundaries. Any mint operation already in flight when either method is called is prevented from caching **or returning** its older token to waiting callers; those callers receive the exported `InstallationTokenInvalidatedError` and may retry through their normal bounded operation policy. A request started after per-installation invalidation performs a fresh mint and does not join the stale request. This prevents a concurrent request from continuing with a credential that another request has already rejected with HTTP 401.

This behavior is covered by deterministic regression tests. The tests have been added but were not executed for this change; no live GitHub authentication was attempted.

### Raw-body webhook signature verification (pure helper, not wired)

`src/github-webhook-signature.ts` verifies `X-Hub-Signature-256` with HMAC-SHA256 and a constant-time digest comparison. It requires the original request bytes, a configured secret, and a bounded `X-GitHub-Delivery` identifier; it returns the delivery ID and SHA-256 body digest for the durable idempotency layer. The caller must capture the raw body before JSON parsing and load the secret from a deployment secret manager. This helper is not connected to the Probot listener or any public endpoint. It does not persist deliveries, implement replay policy, enqueue jobs, or execute repository code.


### Verified webhook ingress (pure orchestration adapter, not wired)

`src/github-webhook-ingress.ts` verifies the HMAC against the original raw bytes before parsing JSON, accepts only `pull_request.opened` and `pull_request.synchronize`, validates the repository name, PR number and full head SHA, and delegates to `enqueueJob` so delivery claiming and job creation share the PostgreSQL transaction boundary. Other event types and PR actions are explicitly ignored after signature verification. Invalid signatures, JSON and payload fields are rejected before storage is touched. The caller injects the orchestration store and clock. This module does not register an HTTP endpoint, connect to Probot, publish Check Runs, mint credentials, start workers, or execute PR code; deployment wiring remains a separate reviewed step.


### Probot verified-event adapter (not wired)

`src/probot-webhook-ingress.ts` adapts Probot's delivery ID, event name and parsed payload to the atomic orchestration store. It must only be called from a Probot handler after Probot's webhook middleware has verified the HMAC signature; it is not a substitute for signature verification and must never receive arbitrary client input. It hashes the parsed payload to detect delivery-ID reuse with different content, accepts only `pull_request.opened` and `pull_request.synchronize`, validates repository/PR/head fields, and delegates to `enqueueJob`. The raw-byte HTTP ingress and this Probot adapter are alternative host integration boundaries; do not pass one delivery through both. This module does not register listeners, create a database pool, publish Checks, start workers, or execute PR content.


### Injected Probot handler composition (not enabled by default)

`src/probot-runtime.ts` exposes `registerGitHubAppHandlers` and `createGitHubApp`. The host may inject an `OrchestrationStore` (for example, `PostgresOrchestrationStore`) and a clock. Probot's signature middleware runs before the registered handlers. With a store configured, `pull_request.opened` and `pull_request.synchronize` flow through the Probot verified-event adapter and the atomic delivery/job transaction. Storage failures intentionally propagate so Probot can return an error and GitHub can redeliver. Without a store, the default app remains passive and only logs the delivery identifier. The module does not create a pool, read environment secrets, enable a listener, mint installation tokens, publish Check Runs, or start an executor. A deployment composition root must own those resources and must not enable writes until permission review.


### Installation-authenticated Checks API facade (not wired)

`src/installation-checks-api.ts` creates an Octokit-compatible Checks API facade that obtains an installation-scoped short-lived token from the injected `InstallationTokenProvider` for each API call, then asks the host factory to create a client bound to that installation. A 401 invalidates the cached token for the next call and is surfaced; this layer does not replay the failed operation, so a Check Run create POST is never repeated here. The host factory must enforce installation ownership, least-privilege permissions, bounded timeouts, and must not log tokens. No private key, token, permission change, network client, or live GitHub API call is included.


### Quality Gate Check Run formatting (pure, not wired)

`src/quality-gate-check-run.ts` converts a Quality Gate result plus its diagnostics into the GitHub Checks output shape. It includes the evaluation timestamp, severity totals, active suppressions, blocking count, and fail-closed validation counts. Source findings become GitHub annotations only when their project-relative path and one-based line are safe. Annotation levels map error → failure, warning → warning, and info/hint → notice. The formatter caps annotations at GitHub's 50-annotation request limit and reports truncation in the summary.

This is a pure formatter and is not called by Probot or the Check Run publisher. It does not grant execution authority, add App permissions, or publish results. Wiring it requires a trusted producer of the final Quality Gate artifact, durable job/lease authorization, deployment configuration, and a reviewed `Checks: write` permission increase.

The `CheckRunPublisher` also accepts an optional final `qualityGate` payload for a terminal job. It rejects output that contradicts the durable job's success/failure state, validates GitHub output/annotation bounds, and passes the formatted annotations through the existing idempotent publisher. The Probot webhook and worker still do not supply this payload; this is a tested publisher handoff, not end-to-end publication.


### Bound Quality Gate artifact contract (validation only)

The validator also revalidates each normalized diagnostic against the shared contract's field, severity, suppression and source-path constraints. It recomputes severity totals and invalid diagnostic indexes from the received diagnostic array rather than trusting those summary fields, correlates blocking findings to their exact source entries, and rejects impossible calendar timestamps. This remains shape/consistency validation only; authenticity comes exclusively from the future authenticated worker ingress.

`src/quality-gate-artifact.ts` defines the versioned envelope for a final Quality Gate result. Its provenance binds the artifact to the exact durable job ID, repository, PR number, full head SHA, worker lease owner and fencing generation, plus a per-execution RunId and production timestamp. Validation rejects stale lease generations, cross-repository/PR/SHA artifacts, contradictory terminal decisions, malformed finding-to-diagnostic references, invalid indexes, oversized JSON (5 MiB) and more than 10,000 diagnostics.

This is a validation contract, **not an authenticity mechanism or worker implementation**. The caller must obtain the envelope through an authenticated control-plane channel from a trusted worker and must never accept an artifact uploaded or modified by the pull request as proof of execution. The artifact is not yet produced by the PowerShell engine, persisted by the worker, or passed to the Check Run publisher. No Check Runs are published by this change.


## Trusted worker ingress architecture

The next integration boundary is documented in [Trusted GitHub App Worker Ingress](../../Docs/GITHUB_APP_TRUSTED_WORKER_INGRESS.md). It specifies per-worker HMAC authentication, durable nonce/replay protection, lease-generation fencing, trusted artifact acceptance and current-PR-head checks. This is an architecture decision record only: no worker endpoint, execution provider, trusted artifact persistence or automatic Check Run publication is implemented by that document. Do not execute pull-request code in the Probot process or a Vercel control-plane function; an isolated ephemeral runner remains a required, separately selected component.


### Worker request authentication (first implementation slice)

The GitHub App package exports \`verifyWorkerRequest\`, \`authenticateWorkerRequest\` and \`buildWorkerRequestCanonical\`. \`verifyWorkerRequest\` validates the per-worker HMAC-SHA256 over the exact raw body digest and canonical method/path/timestamp/nonce fields without consuming the nonce; it returns the server-receipt-based \`nonceExpiresAt\` for a later atomic transaction. \`authenticateWorkerRequest\` remains a convenience wrapper that verifies and consumes through the injected nonce store. Both reject malformed identities, ambiguous paths (including dot segments, percent-encoded paths, backslashes, query strings and fragments), stale timestamps, invalid signatures and oversized bodies.

\`PostgresWorkerNonceStore\`, backed by migration \`003_worker_nonces.sql\`, provides standalone durable nonce consumption. For trusted artifact ingress, use \`PostgresJobLeaseStore.persistQualityGateArtifactAndCompleteWithNonce\`: after HMAC verification and artifact validation, it consumes the nonce, rechecks the fenced lease, persists the artifact and completes the job in one PostgreSQL transaction. A replay returns \`replay\`; a stale lease rolls back the nonce and returns \`stale\`; an identical artifact retry with a fresh nonce returns \`duplicate\`. This remains a storage/authentication primitive, not an HTTP endpoint or worker runner.


### Durable trusted Quality Gate artifact persistence

Apply `migrations/004_quality_gate_artifacts.sql` after migrations 001–003. It creates `uci_cd_quality_gate_artifacts`, keyed by job ID and lease generation, with a unique run ID per job, terminal decision, canonical JSON payload and SHA-256 digest.

`PostgresJobLeaseStore.persistQualityGateArtifactAndComplete` is the atomic acceptance boundary for an artifact that has **already** passed `validateTrustedQualityGateArtifact` after authenticated worker ingress. It:
- Rechecks the exact job, repository, PR, head SHA, worker ID, fencing generation and unexpired running lease in the terminal UPDATE.
- Persists the artifact and terminal job transition in one PostgreSQL transaction; an insert failure rolls the job transition back.
- Returns `stale` if the lease is no longer current, `accepted` after the transaction commits, and `duplicate` for an identical retry of the same fenced attempt.
- Rejects a different digest for an already committed lease as an integrity conflict.

The adapter calculates the digest from the serialized validated artifact. \`persistQualityGateArtifactAndComplete\` is the storage-only variant; \`persistQualityGateArtifactAndCompleteWithNonce\` additionally inserts the verified request nonce in the same transaction. Neither method authenticates the HTTP request or validates the artifact schema itself: callers must use \`verifyWorkerRequest\` over exact raw bytes and \`validateTrustedQualityGateArtifact\` before calling the combined method. No HTTP worker endpoint, isolated runner or Check Run publication is wired. The PostgreSQL integration suite covers storage-only persistence; unit tests cover the combined nonce/artifact transaction.


### Framework-neutral trusted worker artifact ingress (not HTTP-wired)

\`src/worker-artifact-ingress.ts\` exports \`acceptWorkerQualityGateArtifact\`. It requires the canonical POST route, verifies HMAC against exact raw bytes before parsing strict UTF-8 JSON, validates the versioned envelope, reloads the exact active worker lease, validates artifact provenance and Quality Gate consistency, and resolves the current PR head before calling the combined nonce/artifact/lease transaction. It returns accepted, duplicate, stale, replay or superseded outcomes. The database transaction rechecks the lease and remains authoritative if the lease changes after the lookup. A GitHub head can still move after preflight; publication must recheck it immediately before creating/updating a Check Run.

This is a framework-neutral service only. It does not register an HTTP route, preserve raw bytes in a web framework, create a database pool, call GitHub itself, start a worker, or execute repository code. The host must provide the credential provider, lease store and current-head resolver.

### Fetch API HTTP adapter (not registered)

\`src/worker-artifact-http-adapter.ts\` exports \`handleWorkerArtifactHttpRequest\` for a Vercel/serverless host using the standard Fetch API. It requires HTTPS, the exact canonical route and JSON content type; checks declared and streamed body sizes before parsing; preserves the exact body bytes; reads the four \`x-uci-worker-*\` authentication headers; and maps accepted, duplicate, replay, stale, superseded and validation/authentication failures to bounded HTTP status responses with \`Cache-Control: no-store\`. Internal errors are returned generically without database/GitHub details.

This adapter does not register a route, configure TLS, trust forwarded headers, create a database pool or enable the worker. The deployment host must terminate TLS, preserve the original path and pass the untouched Request body. Do not parse and reserialize JSON before calling the adapter.

### Worker-side request signing helper

\`signWorkerArtifactRequest\` in \`src/worker-artifact-client.ts\` signs already-serialized JSON bytes with the same canonical request format accepted by \`verifyWorkerRequest\`. It generates a cryptographically random nonce by default, enforces body/secret/nonce bounds and returns the exact bytes plus the required \`x-uci-worker-*\` headers. The isolated worker must retrieve its secret from a runtime secret provider; it must never commit or log that secret. The helper does not send network requests or execute project code.

### Signed execution grants

The GitHub App exports \`issueExecutionGrant\` and \`verifyExecutionGrant\`. Grants use Ed25519 so only the control plane holds the private signing key; workers receive public verification keys identified by \`keyId\`. Claims bind the worker, job, repository, PR, exact head SHA, lease generation, policy digest, allowlisted capabilities and short expiry. The initial capability allowlist excludes delivery and arbitrary commands. The low-level signing helper remains a contract primitive; the durable service described below revalidates and persists grants against active leases. Neither layer provisions a worker or executes project code.
- Verification also requires the caller-supplied approved policy digest and exact capability set to match the signed claims; a valid signature cannot silently broaden the worker's approved plan.

### Durable Execution Grant service

The GitHub App now exports `PostgresExecutionGrantStore`, `issueDurableExecutionGrant`, `consumeDurableExecutionGrant` and `revokeDurableExecutionGrant`.

- Migration `005_execution_grants.sql` stores grant identity, worker/job/PR/head/lease fencing, policy digest, capability set, issue/expiry times and revocation/consumption timestamps. It stores only a SHA-256 digest of the bearer token, never the token or private signing key.
- Issuance signs the approved policy digest and exact capability allowlist, then inserts the grant only after a PostgreSQL transaction locks and rechecks the exact running job lease, worker, generation, repository, PR and head SHA using the database clock.
- Consumption verifies the Ed25519 signature against the durable record, compares the exact token digest and atomically marks the grant consumed only while the same fenced lease remains active. A grant can be consumed once.
- Revocation is durable and only affects an unused grant; optional worker scoping prevents accidental cross-worker revocation.
- Delivery and arbitrary commands remain outside the capability allowlist.

This is a storage/service boundary, not a worker runtime. It does not provision isolated compute, fetch private keys from a KMS, deliver grants to a worker, execute repository code, or publish Check Runs. Key management and worker transport must be provided by the deployment control plane. PostgreSQL integration tests require `DATABASE_URL`.


## Atomic worker dispatch with durable grants

`src/worker-dispatcher.ts` adds `PostgresWorkerDispatcher`. It claims the oldest queued (or expired, retryable) job with `FOR UPDATE SKIP LOCKED`, increments the lease fencing generation, signs a short-lived Ed25519 Execution Grant, and inserts only the grant digest and signed claims into `uci_cd_execution_grants` in the same PostgreSQL transaction. If grant persistence fails, the lease claim is rolled back. If no job is available, no grant is issued.

The dispatcher is a control-plane primitive, not a production worker runtime: it does not execute PR code, transport the grant, renew leases, or publish GitHub Check Runs. Configure a dedicated worker identity, Ed25519 private key held outside the repository, a narrowly scoped policy/capability set, and bounded lease/retry settings. The grant's private signing key must never be sent to a worker. The current dispatcher does not add GitHub App permissions.


The dispatcher also caps the default grant lifetime to the initial lease duration and rejects an explicitly configured grant TTL longer than that lease. Lease renewal and grant rotation/re-issuance remain a separate worker-lifecycle milestone.


### Authenticated worker heartbeat

`src/worker-heartbeat.ts` exports `renewWorkerHeartbeat` for the canonical `POST /api/uci/workers/heartbeat` route. It verifies the HMAC against the exact raw request bytes, validates a strict bounded payload, and renews only the currently active worker/job/lease-generation tuple. The nonce insert and lease renewal share one PostgreSQL transaction: replays do not extend a lease, and a stale lease rolls back nonce consumption. PostgreSQL `clock_timestamp()` is authoritative for lease expiry and renewal. The host still must register and expose the HTTPS route, preserve raw bytes, inject the credential provider and pool, and implement worker scheduling/shutdown. This does not execute repository code or publish Check Runs.


### Unified worker HTTP router

`src/worker-http-router.ts` exports `handleWorkerHttpRequest`, a Fetch API router that dispatches the canonical artifact-ingress and heartbeat paths to their independently injected adapters. Both endpoints require HTTPS and exact paths; heartbeat requests enforce JSON content type, bounded streaming body reads, content-length consistency and the existing HMAC/nonce checks. Responses are non-cacheable and intentionally generic. The router is a handler, not a deployment: the host must register it on the intended HTTPS route, compose credential providers and PostgreSQL pools, configure TLS/timeouts/rate limits, and keep worker credentials inaccessible to checked-out PR code. No Probot route, Vercel deployment or runner is automatically enabled by this module.


### Worker heartbeat signing client

`src/worker-heartbeat-client.ts` exports `signWorkerHeartbeatRequest`. It creates the strict `{jobId, leaseGeneration}` JSON body, generates a cryptographically random nonce by default, and signs the exact bytes for the canonical heartbeat route using the same HMAC canonicalization as the server. Tests verify direct compatibility with `verifyWorkerRequest`. The helper does not send network requests or retrieve credentials; the worker host must inject its secret from a runtime-only secret provider.


### Worker heartbeat runtime loop (host-injected)

`src/worker-runtime.ts` exports `runWorkerHeartbeatLoop`. It schedules heartbeat renewals before the lease safety margin, signs each request with the existing worker HMAC helper, and accepts renewals only for the same fencing generation. Transient transport failures are retried with a bounded retry interval only while the current lease has enough remaining time. Stale/replayed responses, generation mismatches and an exhausted safety window stop the loop fail-closed and report a lease-loss reason; an external `AbortSignal` provides cooperative shutdown.

The clock/sleep and transport are injectable for deterministic tests. This is a lifecycle primitive, not a complete worker: it does not start job execution, create a child process, enforce OS/container isolation, terminate a running task, obtain secrets, or register/deploy the HTTP endpoint. The host must connect lease loss and abort to cancellation of the job process and must keep worker credentials outside the checked-out repository workspace.


### Lease-bound task cancellation

`src/leased-worker-task.ts` exports `runLeasedWorkerTask`, which couples an injected task callback to the heartbeat loop. The task receives an `AbortSignal`; normal task completion stops heartbeat renewal, and external cancellation stops both lifecycles. If the lease is stale, replayed, expired or fenced by a newer generation, the task signal is aborted and an optional host `terminate` hook is awaited.

The host's `terminate` implementation must terminate the actual child process/container and confirm its shutdown. The callback is deliberately injected: this package does not launch processes, create containers, or claim that aborting an in-process promise can forcibly stop arbitrary code. Do not run pull-request code in the GitHub App process. The isolated runner must own execution and credentials separately.


### Isolated runner provider boundary (not a sandbox implementation)

`src/isolated-runner.ts` exports `runIsolatedWorkerJob` and the `IsolatedRunnerProvider` contract. The worker verifies the Ed25519 Execution Grant and its exact job/PR/head/lease/policy/capability binding before requesting compute. Only the verified, frozen, capability-scoped claims and bounded resource limits are passed to the provider; the bearer grant is not forwarded to the provider or repository process. Provisioning is abortable and bounded to 120 seconds; cancellation during startup is propagated, and any handle returned late is terminated and disposed. After startup, the lifecycle enforces the configured execution timeout, calls the provider's termination hook on external cancellation/timeout, and disposes the ephemeral handle.

This is deliberately an adapter boundary, **not a security sandbox**. A production provider still must implement and demonstrate ephemeral VM/container isolation, exact-SHA checkout, CPU/memory/disk/network limits, credential separation, capability enforcement, process-tree termination and cleanup. The provider must never expose worker HMAC secrets, GitHub installation tokens, signing keys, database credentials or control-plane environment variables to repository-controlled code. No provider is selected or deployed by this package. See [RUNNER_PROVIDER_ADR.md](./RUNNER_PROVIDER_ADR.md) for the accepted isolation target, rejected deployment assumptions, and production acceptance tests. The local VS Code Docker sandbox is a separate trust domain and must not be reused as the remote PR worker; its workspace-secret exposure gates remain fail-closed.


## Remote runner provider candidate — Vercel Sandbox

The first concrete provider candidate is **Vercel Sandbox**, not Vercel
Functions. Sandbox provisions a dedicated Firecracker microVM per sandbox and
supports a host-enforced egress firewall. An injectable adapter and tested
SDK binding are now present, but production execution is not wired or enabled.
See [the runner provider ADR](RUNNER_PROVIDER_ADR.md).

The future adapter must create non-persistent sandboxes with explicit
`networkPolicy: "deny-all"`, use a controlled versioned image, transfer only
a bounded source archive from a trusted exact-SHA checkout, and keep every
GitHub/worker/database/signing credential outside the guest. It must enforce
plan-aware time/resource/output limits and verify stop/cleanup on all paths.
Vercel Sandbox defaults to permissive egress unless a policy is supplied.


### Remote dependency resolution boundary

The runner image's preinstalled language tools are not equivalent to installing each repository's project dependencies. The current Sandbox policy is `networkPolicy: "deny-all"`, and the source-transfer flow does not install npm, Python, Composer, Bundler, Maven/Gradle, Cargo, NuGet, or other project dependencies. Do not enable unrestricted egress or run package-manager bootstrap scripts to work around this.

The local pipeline now includes a read-only JavaScript preflight: when `package.json` declares required dependencies, the selected adapter is marked `BLOCKED` before its command starts if `node_modules` or any direct required package directory/manifest is missing or malformed. It rejects linked path segments and validates installed package manifests as JSON. An end-to-end smoke test confirms that a real JavaScript lint stage is marked `BLOCKED` before npm is invoked when a declared package is missing. This does not verify transitive dependency completeness, lockfile integrity, or package provenance; it is not a remote dependency resolver. Other ecosystems still rely on their tool/runtime availability and fail closed when the command cannot run.

The initial remote runner must fail closed when a capability requires unavailable dependencies. A verified offline cache or a separate, isolated dependency-fetch stage requires its own design, integrity/provenance checks, credential boundary, tests, and approval. See [DEPENDENCY_RESOLUTION_POLICY.md](./DEPENDENCY_RESOLUTION_POLICY.md). Remote execution remains disabled until this gap and the other production acceptance criteria are closed.

### Vercel Sandbox adapter foundation

`src/vercel-sandbox-provider.ts` adds an injectable provider adapter for the
Vercel Sandbox SDK. It explicitly requests a non-persistent sandbox, a
`deny-all` egress policy, a SHA-256-pinned image, bounded source-file transfer,
and vCPU allocations supported by the platform. The SDK derives 2048 MiB
of memory per vCPU, so the adapter rejects any request whose memory limit does
not exactly match that allocation. It also enforces the configured session timeout and vCPU ceilings (4 vCPUs
by default for the connected Hobby plan), validates a canonical absolute
workspace root, rejects unsafe or duplicate paths, and retries cleanup once after a stop failure. Repeated cleanup failure is
surfaced as an aggregate error instead of being hidden. Resource ceilings may be raised only after the
operator verifies the Vercel plan and configures its actual limits.

The adapter deliberately injects two trusted control-plane dependencies:
an exact-SHA source resolver and an approved-capability executor. Neither may
run PR-controlled scripts during checkout or accept arbitrary host commands.
The concrete SDK binding now lives in `src/vercel-sandbox-sdk.ts` and exports
`createVercelSandboxSdkAdapter(Sandbox)`. It maps the SDK's static
`Sandbox.create()` API, `name`, `writeFiles`, object-form `runCommand`, and
permanent `delete({ deleteOrphanSnapshots: true })` cleanup into the provider
contract; it verifies `persistent === false` and passes cancellation to
startup. `@vercel/sandbox` is an optional peer dependency so installations
that do not enable remote execution do not load the SDK. To activate the
adapter in a worker deployment, install the compatible SDK
(`npm install @vercel/sandbox@5.2.0`) on Node.js 22.19.0 or later, then pass
the imported `Sandbox` class to the factory. The SDK adapter and provider
contract have unit tests, but no live Vercel provisioning or hostile-code
acceptance test has been run. Trusted checkout, approved executor, production
image, deployment credentials, quota/reconciliation, and provider-level
adversarial tests remain pending. The adapter is not wired into Probot or
production dispatch, and remote execution remains disabled.

The connected Vercel team currently reports the Hobby plan. The adapter therefore defaults to a 45-minute maximum session and rejects longer requests before provisioning; operators may raise the configured ceiling only after verifying an upgraded plan. This is separate from the engine's generic two-hour execution ceiling.


### Trusted exact-SHA source resolver

`src/github-trusted-source-resolver.ts` adds
`GitHubTrustedSourceResolver`, backed by the GitHub App installation-token
provider. It verifies the PR's current head against the signed grant before
reading source and checks the PR head again after all blobs are downloaded.
It resolves the commit and recursive Git tree through the GitHub API, then
fetches individual Git blobs without cloning the repository, extracting an
archive, or running repository scripts.

The resolver fails closed on truncated/unverified trees, symlinks, submodules,
unsupported Git modes, unsafe or case-colliding paths, oversized responses,
file-count/aggregate/per-file limits, blob metadata mismatches, and Git blob
SHA-1 integrity mismatches. Defaults are at most 2,000 files, 25 MiB total,
10 MiB per file, and four concurrent blob reads. API responses are streamed
under explicit byte limits; redirects are rejected; a 401 invalidates the
cached installation token. Cancellation is propagated to in-flight reads.

This is a trusted source-transfer component, not a complete worker activation.
`src/github-vercel-sandbox-provider.ts` exports
`createGitHubVercelSandboxProvider`, which composes this resolver with the
Vercel provider. The provider resolves and validates all source files before
creating billable VM compute, so stale PR heads, symlinks, unsafe paths and
size-limit failures do not provision a sandbox. The composition helper accepts
the SDK adapter, installation-token provider, image and trusted approved-plan
executor as explicit dependencies. Example:

```ts
const provider = createGitHubVercelSandboxProvider({
  sdk: createVercelSandboxSdkAdapter(Sandbox),
  installationId,
  tokenProvider,
  image: runnerImageDigest,
  executeApprovedCapabilities: createVercelSandboxApprovedExecutor({
    workspacePath: "/vercel/sandbox/workspace"
  })
});
```

The resolver and composition tests use a mocked GitHub API; private-repository
credentials, live GitHub App installation access, source checkout under a real
PR, and end-to-end VM provisioning remain unvalidated. The helper is not yet
wired into the deployed worker dispatcher or production environment. No
PR-controlled code is run during checkout, and remote execution remains
disabled.

For pull requests from forks, the resolver uses the PR's current
`head.repo.full_name` as the source repository while keeping the PR lookup
bound to the base repository and PR number. The source repository must be
readable by the configured GitHub App installation token; unavailable or
deleted fork repositories fail closed. Closed PRs are not checked out.


### Approved capability executor adapter

`src/vercel-sandbox-approved-executor.ts` exports
`createVercelSandboxApprovedExecutor`. It invokes only the fixed,
image-owned `/opt/uci/bin/uci-runner` entrypoint with the signed capability
identifier and the configured workspace path as separate arguments. It does
not invoke a shell, accept PR-supplied commands, or accept an executable path
inside the untrusted workspace. It rejects `delivery` and unknown/duplicate
capabilities, applies the remaining total execution deadline to each command,
propagates cancellation, stops on the first nonzero exit code, and bounds
combined stdout/stderr to 1 MiB per capability by default.

This module is an invocation adapter. The corresponding PowerShell entrypoint
source now lives at `integrations/github-app/runner/uci-runner.ps1`; it accepts
only the fixed `execute` action, the five signed capabilities, a canonical
workspace path and a bounded timeout. It launches the trusted engine with
`ProcessStartInfo.ArgumentList` (no shell), strips the child environment to a
small allowlist, rejects symlinked workspace/engine entrypoints, and kills the
engine process tree when its deadline expires. The engine CLI now exposes
`execute-capability`, plan-only by default and requiring `-Approve` for actual
execution; `delivery` is not an accepted worker capability.

The runner image must still place the script at `/opt/uci/bin/uci-runner`, the
engine and its modules under `/opt/uci/engine`, and install a reviewed toolchain.
No Dockerfile/image publication workflow was added: repository policy requires
explicit maintainer authorization before changing publishing workflows or
permissions. The image artifact, tool inventory, capability handlers and
adversarial image tests remain pending. Remote execution must remain disabled.


## Worker service loop (host-composed)

`runWorkerService` provides the sequential control loop for a worker host. It polls the durable dispatcher, binds each job to the configured worker identity, runs the task under the fenced heartbeat lifecycle, and calls a host-supplied finalizer only when execution completes or fails while the lease remains valid.

The host must provide:

- a PostgreSQL-backed `PostgresWorkerDispatcher`;
- a heartbeat transport and worker HMAC secret from the deployment secret manager;
- a mandatory `consumeGrant` callback that atomically consumes the one-time durable grant; `runWorkerService` refuses to call `execute` unless this callback returns exactly `true`;
- an `execute` callback that provisions or executes untrusted code only after grant consumption succeeds;
- a `finalize` callback that validates and atomically persists the Quality Gate artifact against the active lease, then coordinates Check Run publication under the approved GitHub permission model;
- a termination callback that destroys the actual VM/process when the lease is lost.

The loop deliberately does not create a database pool, load credentials, start a sandbox, upload artifacts, or call GitHub APIs itself. Those are deployment-owned adapters and remain explicit integration gates. A lease lost or external shutdown never invokes the terminal finalizer.


A production host can use `createDurableWorkerGrantConsumer({ persistence, resolvePublicKey, now })` as the mandatory `consumeGrant` callback. It verifies the Ed25519 token against the persisted token digest and key registry, atomically consumes the one-time grant, then binds the verified claims to the dispatched job ID, repository, PR number, head SHA, worker identity and lease generation. A rejected, replayed, expired or mismatched grant prevents the worker service from invoking the execution callback.


### Persisted Quality Gate → GitHub Checks finalizer

`PostgresQualityGateResultReader` loads only an artifact committed for the exact terminal job, worker identity and lease generation. `publishStoredQualityGateResult` checks the artifact/job provenance again, resolves the current PR head, refuses superseded revisions, formats the trusted diagnostics with `buildQualityGateCheckRunOutput`, and delegates publication to `CheckRunPublisher`. The publisher remains responsible for its PostgreSQL advisory lock, authorization callback, Check Run correlation/recovery and remote update. The host must inject the installation/repository IDs, current-head resolver, publisher transport and publication authorizer; this module does not grant GitHub permissions or create credentials.


`PostgresCheckRunPublicationAuthorizer` supplies the publisher authorization contract from durable state: queued checks require the exact job to remain queued; running checks require the live worker + lease generation; terminal checks require a matching committed Quality Gate artifact for that worker and generation. Inject this authorizer into `CheckRunPublisher` alongside `PostgresCheckRunPublicationStore`. The host still owns the installation-scoped Checks API transport and permission approval.


`createPostgresCheckRunPublisher({ pool, transport })` now composes the PostgreSQL advisory-lock store and `PostgresCheckRunPublicationAuthorizer` around the injected Checks transport. The same host pool is used for publication serialization and durable authorization. Supply an installation-scoped `GitHubCheckRunHttpTransport` whose client factory obtains a short-lived installation token. This factory does not grant `checks: write`, create tokens, or enable publication in the Probot webhook handlers.


### Worker HTTP client transports

`src/worker-http-client.ts` now provides `createFetchWorkerHeartbeatTransport` and `createFetchWorkerArtifactTransport` for a worker host that needs to call the authenticated HTTPS endpoints. Both accept an HTTPS origin only (no embedded credentials, path, query or fragment), use the package's fixed route paths, send the exact signed raw bytes and authentication headers, disable redirects/cache, and bound/validate JSON response bodies. Each request and response read also has a hard 30-second deadline by default (`requestTimeoutMs`, configurable from 100 ms to 300 seconds); the deadline is composed with the caller's `AbortSignal`, so host shutdown still cancels in-flight I/O. Heartbeat deadline expiry is classified as a retryable transport failure and remains subject to the existing lease safety window; artifact deadline expiry fails closed. The heartbeat transport accepts only the documented `renewed`, `stale` and `replay` shapes; the artifact transport accepts only `accepted`, `duplicate`, `stale`, `replay` and `superseded` statuses with their expected HTTP codes. Unexpected statuses, redirects, malformed JSON, oversized responses and non-JSON responses fail closed.

The Fetch implementation is injectable for deterministic tests. These adapters do not retrieve secrets, add GitHub credentials, provision infrastructure or register server routes. The host must still obtain the HMAC secret from its runtime secret manager, construct signed requests with `signWorkerHeartbeatRequest` / `signWorkerArtifactRequest`, and provide cancellation, retries and operational supervision appropriate to its deployment. The new adapters have automated unit tests; CI execution remains pending while the maintainer-reported GitHub token outage is in effect.


### PostgreSQL worker host composition

`src/postgres-worker-service.ts` exports `runPostgresWorkerService`. It composes a `PostgresWorkerDispatcher`, `PostgresExecutionGrantStore`-backed `createDurableWorkerGrantConsumer`, and the HTTPS Fetch heartbeat transport, then runs the existing sequential worker loop. The host supplies the PostgreSQL pool, worker identity/HMAC secret, GitHub `installationId`, Ed25519 private signing key and policy, public-key resolver, API origin, execution callback, terminal artifact/finalization callback, termination hook and shutdown signal. The configured worker identity is applied by the composition root to the dispatcher rather than accepted as a second identity in dispatch options. The dispatcher scopes claims and retry-exhaustion handling to repositories with exactly one active registry link belonging to that installation.

This closes the in-process wiring gap for dispatch → durable grant consumption → heartbeat → host execution callback. It is not a deployment: the host still provisions PostgreSQL/TLS and migrations, obtains secrets from a secret manager, supplies a trusted executor and fenced artifact finalizer, registers the HTTPS endpoints, and owns process/VM supervision. The composition does not grant GitHub permissions or enable remote execution. Heartbeat HTTP requests now receive the worker loop's AbortSignal so shutdown can cancel an in-flight Fetch request.

 
### Durable operational Check Run outbox consumer

`PostgresCheckRunOutbox` in `src/postgres-check-run-outbox.ts` consumes the dispatcher's `lease_expired` publication intents. It claims a bounded batch using PostgreSQL `FOR UPDATE SKIP LOCKED`, commits the claim before any GitHub request, and uses a UUID claim token plus `locked_until` to fence stale workers. Expired claims are reclaimable. Delivery is acknowledged only by the current claim token; transient failures are rescheduled with bounded exponential backoff and a sanitized error code. Claimed rows are fully validated before the claim transaction commits, so malformed durable payloads roll back atomically instead of remaining locked until claim expiry.

The consumer delegates to the existing `CheckRunPublisher` using `terminalReason: "lease_expired"`; it does not invent a Quality Gate artifact. The host must inject a `CheckRunOutboxContextResolver` that resolves the installation ID, repository ID and current PR head from authenticated GitHub state, plus an installation-scoped Checks transport through the publisher. The outbox payload is not an authority for installation identity.

Run `processBatch()` from a host-owned scheduler/supervisor after applying migration 007. This is not yet wired into Probot or deployed as a background process. Production scheduling, authenticated context resolution, GitHub `Checks: write` approval, real PostgreSQL concurrency testing and GitHub API E2E remain outstanding. No workflow, permission or secret was changed; tests are committed but have not been executed on this head.

 
### Installation-scoped operational Check Run outbox composition

`src/github-check-run-outbox-context.ts` exports `GitHubCheckRunOutboxContextResolver`. For every claimed event it asks a host-supplied trusted repository-to-installation resolver, gets a short-lived token through `InstallationTokenAccess`, and reads both repository metadata and the live pull request through an installation-authenticated API client. It verifies repository ID/full name, PR number and a full current head SHA. A 401 invalidates the installation token cache and is surfaced for durable retry.

`src/installation-check-run-outbox.ts` exports `createInstallationCheckRunOutbox`, composing the PostgreSQL publisher, installation-scoped Checks API facade, GitHub Check Run transport, context resolver and outbox consumer. Each process instance is deliberately scoped to one installation; events mapped to another installation are retried without minting a token or attempting publication.

The host still supplies the installation token minter (normally backed by the GitHub App private key in a secret manager), trusted repository-to-installation mapping, Octokit-compatible client factory, PostgreSQL pool and scheduler/supervisor. This composition is not deployed or wired into Probot. It does not grant `Checks: write`, modify App permissions, create secrets or start background work. Tests are committed but have not been executed on this head.

 
### Durable GitHub App installation/repository registry

Migration `008_installation_repository_registry.sql` creates `uci_cd_installation_repositories`; `PostgresInstallationRepositoryStore` upserts and deactivates links. `createPostgresGitHubApp` composes it into Probot runtime handlers. The registry is updated only from Probot-verified installation lifecycle events: `installation.created`, `installation.deleted`, `installation.suspend`, and `installation_repositories.added/removed`. An `installation.unsuspend` delivery is intentionally not sufficient to restore repository links; selection must be reconciled from trusted repository-selection state. Pull-request events enqueue work but never create or reactivate repository links; a delayed or replayed PR delivery therefore cannot undo an owner's repository removal.

Use `store.resolveInstallationId(repositoryFullName)` as the `resolveInstallationId` dependency of `GitHubCheckRunOutboxContextResolver`. It returns an ID only for exactly one active mapping. Missing or ambiguous mappings fail closed. Apply migration 008 before enabling the handler composition, and ensure the GitHub App is subscribed to the corresponding installation webhook events. Migration `009_installation_worker_dispatch_index.sql` adds the partial index used by installation-scoped worker claims.

This registry stores metadata only. It does not mint tokens, query GitHub permissions, grant `Checks: write`, or enable Check Run publication. Tests are committed but have not been executed on this head.

 
### Check Run outbox polling supervisor

`runCheckRunOutboxLoop` provides a sequential host-owned polling loop for a configured outbox processor. It prevents overlapping batches, aggregates claimed/delivered/retried/stale counters, exposes optional batch/error callbacks and stops claiming after an `AbortSignal`; shutdown waits for the in-flight batch to settle. The polling interval is bounded.

The runtime does not start itself, is not registered with Probot and is not deployed. The host must supervise the process, provide graceful shutdown, database lifecycle and the installation-scoped composition. In-flight GitHub API calls are not forcibly cancelled; the loop waits for the current batch to finish.

 
A composed fake-based test in `test/installation-check-run-outbox.test.cjs` exercises the complete in-process `lease_expired` path from outbox claim through installation/repository/PR lookup, durable publisher authorization, Check Run create/update and acknowledgement. It is contract-wiring coverage only; it does not replace real PostgreSQL concurrency tests or a GitHub API end-to-end run.


### PostgreSQL registry-backed outbox worker (composable, not deployed)

The package now exports `createPostgresInstallationCheckRunOutbox` and `runPostgresInstallationCheckRunOutboxWorker`. These factories compose the outbox consumer with `PostgresInstallationRepositoryStore`, using only repository/install links recorded from Probot-verified installation webhooks. The host no longer needs to provide a custom `resolveInstallationId` callback for this path. Missing or ambiguous active ownership remains fail-closed; the fixed installation scope is still checked before publication.

The host must still provide the PostgreSQL pool, installation-scoped token provider, authenticated API-client factory, and lifecycle/supervision. These exports do not start automatically from Probot, create credentials, enable Checks permissions, or deploy a worker. Regression tests have been added but not executed in this environment.

### Heartbeat retry and protocol-failure classification

The heartbeat runtime retries only failures explicitly marked as WorkerHeartbeatTransportError. The built-in fetch transport classifies network-level request failures and HTTP 408, 429 and 5xx responses as retryable, subject to the remaining lease safety window. Unexpected HTTP statuses, malformed/non-JSON payloads, invalid lease timestamps, unknown response states, fencing-generation mismatches and local monotonic-clock failures are not retried as transport failures; they fail closed or propagate to the leased-task supervisor, which aborts and terminates execution. Custom transports may throw the exported WorkerHeartbeatTransportError only when retry is safe. This classification does not extend a lease without a verified renewal.

### Isolated runner image build contract

The initial runner image definition is in `runner/Dockerfile`. It packages the trusted PowerShell engine (entrypoint, Core, Modules and Schemas) separately from PR-controlled workspace content, installs the fixed `/opt/uci/bin/uci-runner` entrypoint, makes the engine tree read-only and runs as UID/GID 10001. The base image must be supplied as an immutable official PowerShell reference in the form `mcr.microsoft.com/powershell@sha256:<64 lowercase hex>`; mutable tags are rejected.

Build locally from the repository root with:

```powershell
pwsh ./integrations/github-app/runner/build-runner-image.ps1 -BaseImage "mcr.microsoft.com/powershell@sha256:<verified-digest>" -Tag "uci-runner:local"
```

The script builds only; it does not log in, push, publish or alter registry permissions. A local Docker image ID is not a registry digest. Before enabling Vercel Sandbox, an authorized release process must verify the official base digest, build and test the image, publish it to an approved registry, record the resulting immutable registry digest, and validate the exact runtime image in a disposable sandbox. No runner image has been built or published by this commit.

 
### Validation update — 13 December 2026

The automatic Monorepo CI for commit `6b5cccbc17e065bc6aaee5192be99a5c7b40d581` passed: 132 shared-contract tests, 206 VS Code adapter tests and 358 GitHub App tests (358/358), followed by a successful PowerShell smoke test and all-workspace build. VS Code Extension CI also passed on Ubuntu and Windows and validated/package-built the VSIX. Runs: `49059164599` and `49059164962`.

This validates the code snapshot and static runner-image contract only. The Docker image has not been built, published or exercised in Vercel Sandbox. The later documentation-only HEAD must complete its own automatic workflows before its exact commit is considered CI-validated.

### Probot-backed terminal Quality Gate publication

- `createProbotPostgresQualityGateFinalizer({ app, pool, installationId })` composes the fenced PostgreSQL Quality Gate result reader, durable Check Run publisher, Probot installation authentication and Octokit Checks/Repositories/Pull Requests APIs.
- The returned function accepts only the terminal job ID, worker ID and lease generation. It loads the committed artifact from PostgreSQL, resolves the repository ID through the installation, re-reads the PR head immediately before publication, and delegates the final fenced authorization and idempotent Check Run update to the publisher.
- The client factory requires all three API groups (Checks, Pull Requests and Repositories); token credentials are passed to Probot's auth strategy as an explicit token object, not as a bare string.
- This finalizer is opt-in. `createProbotPostgresInstallationCheckRunOutbox` wires it to the durable `quality_gate_terminal` event, so the host only needs to run the supervised outbox loop after applying migrations. Direct invocation remains available for a separately managed finalization worker. The GitHub App still needs the reviewed `Checks: write` permission; no real Check Run has been published by this library change.

### Durable terminal Quality Gate publication

The worker artifact transaction now inserts a `quality_gate_terminal` event into `uci_cd_check_run_outbox` in the same PostgreSQL transaction that stores the validated artifact and marks the job terminal. Migration `010_quality_gate_check_run_outbox.sql` extends the event constraint. The event payload contains only the fenced worker ID and lease generation; the artifact itself remains in the trusted artifact table.

The PostgreSQL outbox validates the event payload, confirms the repository/installation/PR context, invokes the Probot-backed finalizer, and acknowledges only after a successful publication or confirmed superseded PR head. Missing finalizer, unavailable artifact and GitHub failures remain retryable with bounded backoff. The lease-expired event path remains separate and does not fabricate a Quality Gate result.


### Bounded worker probe shutdown

The optional worker health listener drains accepted connections for at most 10 seconds by default after SIGINT/SIGTERM, then force-closes remaining HTTP connections so a stalled probe client cannot keep the worker process and PostgreSQL pool alive indefinitely. Set `shutdownTimeoutMs` (1–300000 ms) on `runHostedPostgresSandboxWorkerProcess` to tune this bound. The listener is still closed before worker/outbox loops are aborted; the database pool is closed only after both loops stop. This timeout applies to probe connections, not to arbitrary in-flight GitHub API calls inside the worker loops.


### Check Run publication retry integrity

The publisher verifies the returned Check Run status/conclusion and visible output title/summary after an update. When recovering an already completed Check Run after an ambiguous acknowledgement, it accepts the retry only if the terminal conclusion and visible output match the requested lifecycle. A matching conclusion with stale or different summary content is treated as a publication conflict; completed Check Runs are never rewritten.
