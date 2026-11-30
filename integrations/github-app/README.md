# Universal CI/CD GitHub App

## Runtime and dependencies

The GitHub App uses Probot 14.3.x as a native ESM application. Its runtime requires Node.js `^20.18.1 || >=22`.

The Probot 14 dependency line replaces the older Probot 13 / `@probot/pino@3` chain. That older chain pulled `@sentry/node@8` and vulnerable OpenTelemetry 1.x packages into the application dependency tree. Probot 14 uses `@probot/pino@5`, which no longer installs Sentry as a production dependency. Keep the workspace lockfile in sync with the root manifest and verify the complete monorepo with `npm audit --workspaces --include-workspace-root`.

## Current behavior

The Probot entry point observes these events:

- `pull_request.opened`
- `pull_request.synchronize`
- `installation.created`

The handlers only log repository, pull request, head SHA, and installation metadata. They do not execute repository code, dispatch workflows, create deployments, or write comments.

Probot's webhook adapter is responsible for validating GitHub webhook signatures. Keep the webhook secret configured through the deployment secret manager; never commit it or log it.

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
- Uses explicit bounded page-by-page pagination (`per_page: 100`) and inspects every page when recovering a Check Run by exact name, `external_id`, and head SHA.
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


### Raw-body webhook signature verification (pure helper, not wired)

`src/github-webhook-signature.ts` verifies `X-Hub-Signature-256` with HMAC-SHA256 and a constant-time digest comparison. It requires the original request bytes, a configured secret, and a bounded `X-GitHub-Delivery` identifier; it returns the delivery ID and SHA-256 body digest for the durable idempotency layer. The caller must capture the raw body before JSON parsing and load the secret from a deployment secret manager. This helper is not connected to the Probot listener or any public endpoint. It does not persist deliveries, implement replay policy, enqueue jobs, or execute repository code.


### Verified webhook intake (framework-neutral, not exposed)

`src/github-webhook-intake.ts` composes raw-body signature verification with the existing atomic orchestration store. It accepts only `pull_request.opened` and `pull_request.synchronize`, validates repository, PR number and full head SHA, enforces a configurable raw-body size limit, and returns accepted/duplicate/stale or ignored dispositions. Delivery ID and body digest are persisted by the injected store in the same transaction that inserts the job. This is a pure intake service: it is not registered as an HTTP endpoint or connected to Probot, does not mint installation tokens, publish Check Runs, or execute repository code. The host must preserve raw request bytes and enforce network-level request limits and secret management.


### Octokit-compatible installation auth adapter (injected)

`src/github-app-auth-minter.ts` adapts an injected `createAppAuth`-compatible factory to `InstallationTokenProvider`. The host supplies the App ID and private key (loaded from a secret manager); the adapter requests an installation-scoped token for the supplied installation ID and returns its expiry to the provider. The adapter validates configuration and grant shape but never persists or logs credentials. It does not import an auth library, access environment variables, decide App permissions, or connect itself to Probot. Keep the registered App at the currently documented read-only permission set; this change does not request `checks: write` or any other permission increase. The deployment host remains responsible for key rotation, installation authorization, request timeouts, and permission review.


### Framework-neutral webhook runtime lifecycle

`src/github-app-runtime.ts` composes the verified webhook intake with `PostgresOrchestrationStore`, exposes a small health state, rejects new requests while stopping, drains in-flight requests, and optionally closes the pool only when the host explicitly transfers ownership through a callback. It does not open a listener or register routes with Probot. The deployment host remains responsible for HTTP raw-body capture, TLS/network controls, secret retrieval and listener startup/shutdown. A failed pool shutdown is surfaced as a failed runtime state rather than reported as healthy.

### Raw HTTP webhook adapter (not mounted)

`src/github-webhook-http-adapter.ts` adapts a framework request containing the exact original body bytes and GitHub headers to `GitHubAppRuntime.handleWebhook`. It does not parse JSON, open a listener, register a Probot route or start a server. It returns safe HTTP status/error codes without exposing internal exception messages. The deployment host must install bounded raw-body capture before any JSON parser, enforce TLS/rate limits, and mount the adapter only after a separate security review. No public endpoint is enabled by this package change.
### Node HTTP raw-body handler (factory only; no listener)

`src/github-webhook-node-handler.ts` creates a bounded `IncomingMessage`/`ServerResponse` handler for `POST /webhooks/github` (configurable path). It captures exact bytes with a streaming body limit before JSON parsing, rejects wrong methods/paths and malformed/oversized Content-Length, and delegates to the raw HTTP adapter. It does not call `http.createServer`, bind a port or listen. The host must configure TLS, request/header timeouts, proxy trust, rate limits and shutdown before mounting the returned callback. Public exposure remains disabled until deployment/security approval.
### Composed webhook service (factory; no listener)

`createGitHubAppWebhookService` composes the PostgreSQL-backed orchestration store, webhook runtime lifecycle, secret-manager callback and bounded Node raw-body handler. It retrieves the webhook secret once at service creation and keeps it only in runtime memory. The returned service exposes `handler`, `getHealth` and `shutdown`; it does not create an HTTP server or bind a port. Pool closure occurs only when the host explicitly supplies `closePool`.

This composition still does not create installation tokens, call the Checks API, publish Check Runs, start a worker or execute repository code. The deployment host must own listener/TLS/rate-limit configuration and must separately review public exposure.
### Probot installation token minter adapter

`createProbotInstallationTokenMinter` adapts a host-supplied Probot installation-auth callback to `InstallationTokenProvider`. The host must construct Probot with App ID and private key sourced from its secret manager, then inject the bound installation auth callback. This adapter validates installation ID, token shape and expiry; it does not store/log the token, load private keys, create a Probot app or request additional permissions. The installation's effective permissions remain those configured on the GitHub App; this code does not add `checks:write` or any other scope.
### Installation-scoped Check Run publisher factory

`createInstallationScopedCheckRunPublisher` composes the in-memory `InstallationTokenProvider`, injected Octokit-compatible client factory, `GitHubCheckRunHttpTransport`, durable publication store and publication authorizer for one installation ID. It obtains a short-lived token for each publish operation and refreshes once only after an explicit HTTP 401. It does not retry ambiguous Check Run creation POSTs or refresh on network errors/permission-denied 403 responses. The host still supplies the authenticated client factory, current lease authorizer and PostgreSQL publication store. The GitHub App must already have the required Checks permission; this code does not add or request it.
### PostgreSQL Check Run publication authorizer

`PostgresCheckRunPublicationAuthorizer` checks the durable job row immediately before each publisher operation. Queued publication requires an unleased queued row; running publication requires the exact worker ID, fencing generation and unexpired lease; terminal publication requires the matching terminal state, generation and cleared lease fields. Missing rows, stale generations, state mismatches and expired leases deny publication. The host must still supply this authorizer to the publisher; it does not grant execution authority.
### Lease-aware worker core (one iteration; not started)

`GitHubAppJobWorker.processNext()` claims one queued job with a fencing generation, resolves the repository installation/current head, publishes the in-progress Check Run, renews the lease while an injected execution provider runs, completes the durable job, and publishes the terminal Check Run. A superseded PR head is cancelled without invoking the execution provider. Lost leases prevent completion/publication by the stale worker.

The worker requires an injected provider declaring container/VM isolation, disabled network, no secrets and an ephemeral workspace copy. This declaration is a host contract, not independent sandbox attestation; the provider implementation must be separately audited. The worker core does not spawn processes, create containers, parse workflow commands or execute repository code itself. It processes one job per call and does not start a polling loop.

**Deployment boundary:** instantiate this worker only in a dedicated worker process, never in the Probot/HTTP webhook process. No production worker is started by this package, no runner provider is shipped here, and no Check Run has been published against a real repository.

Worker safety note: the lease-aware worker resolves the PR head both before and after isolated execution. If the head changes while a job is running, the job is finalized as cancelled with `stale_head`; the old execution result is never published as success for the newer revision. Terminal publication failures are surfaced distinctly for reconciliation.


### Worker polling lifecycle (explicit host start)

`src/github-app-worker-runtime.ts` wraps the one-iteration `GitHubAppJobWorker` with an explicit polling lifecycle. The host must call `start()`; importing the module or starting the webhook service does not start workers. It supports idempotent start, graceful stop, configurable normal/idle/failure delays, and health counters without exposing raw exception messages. `stop()` stops future polling and waits for the active cycle to finish; it does not forcibly terminate a running sandbox. The isolated provider must enforce its own hard timeout and honor the worker's lease-abort signal. This runtime is a library component only and is not started by the current app composition root.


### Combined webhook + worker service composition

`src/github-app-service.ts` composes the PostgreSQL-backed webhook service with an explicitly constructed worker runtime. The factory returns the HTTP handler and health snapshot but does not bind a port or start the worker. The host must call `startWorker()` after its own readiness and policy checks. Shutdown stops worker polling and waits for the active job cycle before draining webhook requests and closing the pool. This is still a composition library: no live server, installation token, Check Run permission, or worker process is activated by importing or constructing the service.


### Terminal Check Run publication reconciliation

Apply `migrations/003_check_run_reconciliation.sql` after migrations 001 and 002. It adds `check_run_published_at` and a partial index for terminal jobs whose Check Run publication is still pending. `PostgresTerminalCheckRunReconciliationStore` lists due terminal jobs in stable oldest-first order, persists retry attempts/next-retry timestamps and marks publication only when the persisted Check Run ID still matches. `TerminalCheckRunReconciler` re-resolves the installation and current PR head, republishes the durable terminal state through the installation-scoped publisher, and then writes the marker. Failures receive capped exponential backoff (5 seconds base, 15 minutes maximum by default), preventing a permanently failing oldest job from monopolizing every batch. A successful remote update followed by a failed marker write is safe to retry: the publisher recognizes an already completed matching Check Run and the reconciler can then persist the marker. Failures are isolated per job and returned as safe job IDs; raw exception messages are not exposed. The reconciler is not started automatically and must be scheduled by the host.


### Terminal reconciliation runtime

`src/terminal-check-run-reconciliation-runtime.ts` provides an explicit polling lifecycle for `TerminalCheckRunReconciler`, with configurable normal/idle/failure intervals, graceful stop, health counters and sanitized error callbacks. It is not started by the webhook or worker service. The host must explicitly start it after migration 003 is applied and database/API readiness is established. Shutdown waits for the active batch before the host closes shared resources.


The combined `GitHubAppService` can optionally receive a `TerminalCheckRunReconciliationRuntime`. The host must call `startReconciliation()` explicitly after applying migration 003 and checking readiness; `startWorker()` and webhook handler creation do not start it. Shutdown order is worker drain, reconciliation batch drain, then webhook/pool shutdown so a finishing job can be reconciled before shared database resources close.


### Explicit Node HTTP host

`src/github-app-http-host.ts` binds the composed GitHub App service to Node's HTTP server only when the deployment host calls `listen({ port, host })`. Constructing the host opens no listener. The bind address is explicit; the host does not default to a public interface. It sets bounded request/header/keep-alive timeouts and caps header count and requests per socket. This helper uses plain Node HTTP: production deployments must terminate TLS at a trusted reverse proxy/load balancer, restrict ingress, and apply IP/rate limiting there. Worker and reconciliation activation are separate methods and are rejected until the listener is ready. `close()` stops accepting new HTTP requests, waits for active requests to drain, then shuts down worker/reconciliation services and closes shared resources. The host factory does not read environment variables, create credentials, apply migrations, or start background services automatically.


### HTTP host request limits

The explicit Node HTTP host applies bounded transport defaults before creating the webhook service: a 30-second request timeout, 10-second header timeout, 5-second keep-alive timeout, at most 50 request headers, and at most 100 requests per socket. The timeout options can be overridden by the deployment host within validated ranges (request: 1–300 seconds, headers: 1 second up to the request timeout, keep-alive: 1–120 seconds). These limits do not replace reverse-proxy limits, TLS, rate limiting, connection limits, or deployment-specific monitoring. Bind address and port remain explicit at `listen({ port, host })`.


### Installation-scoped job identity (migration 004)

Apply `migrations/004_installation_scoped_jobs.sql` after migrations 001–003 and while worker/reconciliation runtimes are stopped. Verified `installation.id` and `repository.id` from the signed webhook are persisted on every new job, included in the job ID and uniqueness key, and checked again by the worker, publisher and terminal reconciler before any installation-scoped GitHub API call. This prevents resolving an installation token from an ambiguous repository name or publishing a Check Run under the wrong installation. Legacy queued/running jobs without numeric identity are fenced to terminal failure with `installation_identity_missing` rather than guessed; legacy terminal rows without identity are excluded from automatic reconciliation and need explicit administrative repair if their publication must be retried. New events create installation-scoped jobs.
