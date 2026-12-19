# Hosted deployment runbook — GitHub App

Status: **deployment specification; not evidence of a deployed service**.

This runbook defines the production boundary for the existing GitHub App library. It deliberately does not enable the passive default Probot entry point, grant additional GitHub permissions, execute migrations automatically, or assume that credentials exist.

## 1. Process topology

Deploy the integration as independently supervised roles:

| Role | Responsibility | Long-running process |
| --- | --- | --- |
| Webhook API | Probot signature verification, installation/repository lifecycle registry, durable PR ingress | HTTP service |
| Worker | Claim jobs for exactly one configured installation, consume one-use grants, execute approved capabilities in an ephemeral sandbox, upload terminal artifacts | Worker process |
| Check Run outbox publisher | Claim durable outbox rows, resolve installation context, publish/reconcile GitHub Checks, acknowledge or retry | Worker process |
| Migration job | Apply reviewed SQL migrations in order, once per release | One-shot job |

The worker and outbox publisher must run in a process environment that supports graceful shutdown and sustained background execution. Do not run their polling loops as ordinary serverless request handlers. A Vercel deployment may host request/HTTP surfaces where compatible, but it must not be assumed to supervise an always-on worker.

Run one worker and one outbox publisher per installation unless a future design explicitly proves safe multi-installation isolation. The worker dispatcher requires an explicit positive `installationId`.

## 2. Required host-owned dependencies

The deployment composition root must provide all of the following:

- PostgreSQL pool with TLS, bounded connection acquisition, bounded query/statement timeouts, connection limits, and secret-manager-backed credentials.
- Migrations applied in order before webhook traffic is enabled. Never run migrations implicitly from every web process.
- Probot configured with the GitHub App ID, private key and webhook secret through a secret manager. The outbox role needs the App ID/private key for installation-token minting but does not receive or require the webhook secret.
- Installation-scoped token minting and invalidation, plus an authenticated Octokit-compatible client factory. For the outbox role, `createProbotPostgresInstallationCheckRunOutbox({ app, pool, installationId })` now composes these from the configured Probot instance and the trusted PostgreSQL repository registry; the host must still supervise `runCheckRunOutboxLoop` and close the pool on shutdown.
- A trusted resolver for the selected repository/installation relationship. The PostgreSQL registry populated by verified installation lifecycle events is authoritative.
- A worker identity, signing key for execution grants, public-key resolver, HMAC/worker authentication secret, and HTTPS API base URL.
- A Vercel Sandbox SDK adapter and an immutable runner image reference pinned by digest.
- Approved execution, artifact finalization, VM termination, cancellation and shutdown callbacks.
- Process supervision, structured redacted logs, metrics, alerts, readiness/liveness checks and graceful termination.

The repository exports composable factories for several of these responsibilities. Exports are not a substitute for the host wiring above.

## 3. Configuration contract

The following names are a **proposed host configuration contract**, not currently auto-loaded environment variables. A deployment adapter must validate them before starting any role. The package now exports `validateHostedProcessConfig(role, env)` and `HostedConfigurationError` to validate the webhook API, worker and outbox roles. It requires PostgreSQL `sslmode=verify-ca` or `verify-full` (encryption-only `require` is rejected because it does not verify the server certificate), and checks role-specific required values, worker API HTTPS origin, secret minimum lengths, a bounded JSON Ed25519 grant public-key ring, positive installation IDs and digest-pinned runner image references. It does not load secrets, create a pool, start a process or make deployment decisions. Treat the returned config object as secret-bearing because it retains `DATABASE_URL`; never log or serialize it.

| Variable | Used by | Validation |
| --- | --- | --- |
| `GITHUB_APP_ID` | Webhook API / token minter | Positive integer |
| `GITHUB_APP_PRIVATE_KEY` | Webhook API / token minter | Secret; never log |
| `GITHUB_WEBHOOK_SECRET` | Webhook API only | Secret; not required by worker/outbox |
| `DATABASE_URL` | All database roles | PostgreSQL URL; TLS required in production |
| `UCI_INSTALLATION_ID` | Worker / outbox publisher | Positive integer; one installation per process |
| `UCI_WORKER_ID` | Worker | Stable, unique process identity |
| `UCI_API_BASE_URL` | Worker | HTTPS origin; no credentials in URL |
| `UCI_WORKER_HMAC_SECRET` | Worker / API | Secret with documented rotation procedure |
| `UCI_GRANT_SIGNING_KEY` | Dispatcher | Private signing key; secret |
| `UCI_GRANT_PUBLIC_KEYS` | Worker | Key-id to public-key mapping; support rotation |
| `UCI_RUNNER_IMAGE` | Worker | Immutable image reference pinned by digest |
| `UCI_SANDBOX_TIMEOUT_SECONDS` | Worker | Bounded positive integer |
| `UCI_LOG_LEVEL` | All roles | Allowlisted level; never enable payload/secret dumps |

Do not place private keys, webhook secrets, installation tokens, database credentials, or HMAC material in repository files, build arguments, client bundles, logs, or GitHub Actions artifacts.

## 4. Startup and readiness order

1. Validate role-specific configuration and secret availability. Fail closed on missing or malformed values.
2. Connect to PostgreSQL and verify connectivity. Confirm the expected migration version is present; do not auto-migrate.
3. For worker/outbox roles, verify that the configured installation is positive and that the repository registry can be queried.
4. Verify the runner image is configured by immutable digest and that the sandbox adapter can be initialized without executing repository code.
5. Start the role loop only after all required dependencies pass readiness checks.
6. Mark the process ready only after its handlers/loops are registered. Liveness must not depend on GitHub API availability.
7. On shutdown, stop claiming new work first, abort active work, terminate the sandbox, persist only valid fenced outcomes, release resources, and close the pool.

A worker must not claim jobs for a repository unless the registry has exactly one active link and it belongs to that worker's installation. An installation suspend, uninstall, or repository removal must revoke authorization and invalidate active leases through the existing registry/lease paths.

### Migration runner contract

The package exports `applyPostgresMigrations(pool, migrations)` for a one-shot deployment migration process. The deployment adapter must load the reviewed SQL files from the release artifact and pass the complete ordered set as `{ version, name, sql }` entries. The runner:

- Requires contiguous versions beginning at 1, unique names, non-empty SQL and a 5 MiB per-migration limit.
- Acquires a PostgreSQL session advisory lock so concurrent release jobs cannot apply migrations simultaneously.
- Creates `uci_cd_schema_migrations` and records SHA-256 checksums in the same transaction as each migration.
- Treats unknown versions, missing migration files, renamed migrations and checksum drift as fatal; it never silently skips or rewrites migration history.
- Releases the advisory lock and connection on success or failure.

The function does not discover SQL files, provision the pool, retry transient database outages, or run automatically from Probot/worker processes. The release job must load every migration in the repository's migration directory, invoke the runner once, and fail the deployment if it rejects the migration set. Keep migration SQL immutable after release; add a new numbered migration for schema changes.

## 5. GitHub App permission and event rollout

Keep the App in a restricted test installation initially. Use **Only select repositories** and a disposable repository.

Before enabling Check Run creation:
- Review the exact permission diff and request only the required Checks write permission.
- Subscribe to the required installation lifecycle and pull-request events.
- Verify webhook signature handling and delivery replay behavior.
- Verify install, add repository, remove repository, suspend, unsuspend and uninstall flows.
- Do not reactivate repository access merely because an installation is unsuspended; reconcile the owner's current selected repositories first.

Do not advertise friend beta access until a live installation can open/synchronize a PR, enqueue exactly once, run in the isolated sandbox, persist a trusted terminal artifact, and publish/reconcile a Check Run against the current PR head.

## 6. Release gates

A release candidate is not production-ready until all gates below have evidence:

- [ ] Hosted webhook endpoint is reachable over HTTPS and passes GitHub signature verification.
- [ ] Production PostgreSQL is provisioned, backed up, TLS-enforced and migrated.
- [ ] App credentials are configured in a secret manager; no secret is present in source control.
- [ ] Installation-scoped token minting and API client work against a real test installation.
- [ ] Runner image is built, scanned, published and referenced by immutable digest.
- [ ] Real sandbox execution proves network denial, resource limits, timeout, cancellation and cleanup.
- [ ] Worker process survives restart, lease expiry, database interruption and GitHub rate limiting without duplicate execution.
- [ ] Check Run creation/update/reconciliation is wired into the runtime and tested against GitHub.
- [ ] End-to-end test covers current-head success and stale-head supersession.
- [ ] Installation removal/suspension prevents new claims and terminates active work.
- [ ] Operational alerts, log redaction, backup/restore and key rotation are documented and exercised.

## 7. Current implementation boundary

The current codebase contains reusable components for Probot ingress, PostgreSQL orchestration and leases, installation/repository registry, durable grants, worker heartbeat, artifact ingress, sandbox composition, and Check Run outbox publication. The default `src/index.ts` remains intentionally passive. The host must explicitly compose and supervise the roles described above.

The existing automated tests (including PostgreSQL integration tests) are not a live GitHub App + production PostgreSQL + real sandbox end-to-end test. Do not mark any unchecked release gate complete based solely on unit tests or fake API clients.


The hosted configuration validator parses the GitHub App private key at startup and rejects malformed PEM, non-RSA keys, and RSA keys below 2048 bits. The private key is not copied into the returned config object.

### Terminal Quality Gate publication composition

The outbox and terminal-result paths use the same Probot App credentials but remain distinct operations:

- Use `createProbotPostgresQualityGateFinalizer({ app, pool, installationId })` after authenticated worker artifact ingress has committed a terminal artifact.
- Invoke the returned finalizer with `{ jobId, workerId, leaseGeneration }`; it revalidates the stored terminal artifact, resolves repository identity using the installation API, fetches the PR head again, and publishes through the PostgreSQL-serialized Check Run publisher.
- The host remains responsible for scheduling/retrying this finalizer, recording operational failures, graceful shutdown, and confirming the App's `Checks: write` permission. It is not automatically invoked by Probot or by the worker service.

### Durable terminal Check Run events

Apply migration `010_quality_gate_check_run_outbox.sql` after the existing outbox migration. Worker artifact ingress commits the terminal Quality Gate artifact, job completion and `quality_gate_terminal` outbox event atomically. The outbox process then resolves the trusted installation/PR context and invokes the configured Probot finalizer. It acknowledges only a published or confirmed superseded result; missing artifacts and publication failures are retried.

Do not call the finalizer directly from the worker's HTTP request as the only delivery mechanism: the durable outbox is the retry boundary. The Probot-backed outbox composition wires the terminal finalizer automatically. The host can run the supervised loop through `runProbotPostgresInstallationCheckRunOutbox`; it must still apply migration `010_quality_gate_check_run_outbox.sql`, start Probot, close the pool on shutdown, and grant the GitHub App the reviewed `Checks: write` permission.


### Trusted capability JSON and host-side Quality Gate

The sandbox runner now invokes the engine with `-OutputFormat Json`. Standard output must contain exactly one JSON object:

```json
{
  "schemaVersion": "1.0",
  "capability": "lint",
  "exitCode": 0,
  "diagnostics": []
}
```

The envelope is deliberately limited to those four fields. Each diagnostic must satisfy the shared `QualityDiagnostic` contract and its capability must match the envelope. Guest-supplied `suppression` metadata is rejected: only trusted host policy/configuration may suppress a finding, never the pull-request process itself. The worker rejects malformed JSON, unknown envelope fields, mismatched capability/exit code, incomplete output sequences and unauthorized capability results. Provider exceptions are reduced to a validated error class name in the public artifact; raw exception messages, which may contain bearer tokens or signed URLs, are never copied into Check Run output. The combined JSON output is bounded to 4 MiB before host-side parsing, in addition to per-capability runner limits. Empty diagnostic arrays are valid only when the allowlisted capability actually executed; an unconfigured or skipped capability is represented by a host-generated blocking diagnostic.

The host-side artifact builder does not trust a guest-provided `passed` value or policy. `dispatch.policy` must include the policy object under `qualityGate`, for example:

```json
{
  "profile": "strict",
  "qualityGate": {
    "schemaVersion": "1.0",
    "blockOn": ["error"],
    "failOnInvalidDiagnostics": true
  }
}
```

The complete execution-policy object is hashed into the Ed25519 Execution Grant. Before evaluating findings, the worker recomputes that digest and requires an exact match with the grant. The host then runs the shared `evaluateQualityGate` implementation and constructs the provenance-bound artifact. The PR workspace cannot supply or override the policy, the gate decision, provenance, or artifact builder. The builder snapshots and validates the policy at worker composition/startup, before the polling loop can claim a job. Missing or invalid policy therefore prevents the worker from starting; fix trusted host configuration before enabling that role.

Do not inject a custom `buildArtifact` callback into `runPostgresSandboxWorkerService`; that composition now owns the parser and evaluator. Direct lower-level finalizer factories remain generic for other trusted host compositions.


### Local runner image build smoke

After a successful local Docker build, `runner/build-runner-image.ps1` now runs the actual image-owned entrypoint in a disposable container with `--network none` and a non-root UID/GID tmpfs workspace. It initializes a clean workspace, invokes the JSON capability entrypoint, and requires the expected fail-closed `CAPABILITY_NOT_EXECUTED` envelope. This is a build-script behavior, not evidence that the script was executed in CI or that a registry image was published; this environment had no Docker CLI.
\n\n### Release migration file loader\n\nThe package also exports `loadPostgresMigrations()`. It loads the SQL files shipped in the package migration directory (relative to the compiled module), requires `NNN_name.sql` regular files with contiguous versions beginning at `001`, rejects empty, invalid UTF-8 and files larger than 5 MiB, and returns the complete ordered set for `applyPostgresMigrations`. The release job must call the loader and runner explicitly using a TLS-configured pool; this helper does not connect to PostgreSQL or run during API/worker startup. Ensure the deployment artifact includes `integrations/github-app/migrations/*.sql` beside the compiled `dist` directory.\n
### Startup migration readiness

The package also exports `verifyPostgresMigrationState(pool, migrations)`. Each hosted role should load the complete reviewed migration set with `loadPostgresMigrations()` and call this read-only check before becoming ready. It takes a shared session advisory lock (the migration runner takes the corresponding exclusive lock), verifies every version, name and SHA-256 checksum, and rejects missing, extra or modified migration history. It does not apply migrations. The deployment must run the one-shot migration job first; a role must remain unready if this check fails.


### Bounded PostgreSQL pool factory

The package exports `createHostedPostgresPool(databaseUrl, Pool, options?)` for a host that supplies a node-postgres-compatible Pool constructor. It rejects non-PostgreSQL URLs, missing/duplicate/insecure TLS modes and out-of-range pool/timeouts before constructing the pool. It removes the `sslmode` query parameter before passing the connection string and supplies an explicit TLS configuration with certificate verification enabled, bounded connection/query/statement/lock timeouts, a bounded connection count and TCP keepalive. The host must call `pool.end()` during graceful shutdown. The factory does not import or bundle a database driver, provision credentials, run migrations, or create a deployment; the host must provide a compatible `pg` Pool constructor and call migration readiness before marking the process ready.


### Hosted PostgreSQL startup composition

`openHostedPostgresRuntime({ role, env, Pool, poolOptions? })` composes the role-specific configuration validator, bounded TLS pool factory, database connectivity probe, packaged migration loader and read-only migration readiness check. It returns the validated config, pool, reviewed migration set, migration state and an idempotent `close()` function. If any startup check fails, it attempts to close the pool before rethrowing the original error. This is a database bootstrap primitive, not a complete webhook/worker/outbox process: the host still supplies the PostgreSQL driver, registers the role handlers or loops only after this function resolves, supervises shutdown, and calls `close()`.


### Hosted process lifecycle wrapper

`runHostedPostgresProcess({ role, env, Pool, signal, run, onReady? })` provides a host-owned lifecycle boundary. It opens the validated PostgreSQL runtime first, invokes the optional readiness callback only after connectivity and migration checks pass, runs the role callback with the host's AbortSignal, and closes the pool in a `finally` path. It deliberately does not install OS signal handlers, expose health routes, start Probot or worker/outbox loops by itself, or provision credentials. The deployment entry point remains responsible for wiring the role-specific callback and translating platform shutdown/readiness events into the supplied signal and callback.


### Hosted worker composition helper

The package exports `runHostedPostgresSandboxWorkerHost({ env, Pool, app, worker, signal, ... })` for the worker role. It opens and verifies the bounded TLS pool and complete migration ledger before starting work, derives the outbox installation ID from validated `UCI_INSTALLATION_ID`, and requires the injected worker ID, installation ID, HTTPS API origin and HMAC secret to match the validated deployment environment. Worker and outbox share one pool and one shutdown signal; the helper closes the pool only after both loops stop. The host still supplies the sandbox provider, digest-pinned image configuration, grant signing key, public-key resolver, artifact transport, Probot instance, and OS-level signal/readiness integration. It does not start a webhook HTTP server or apply migrations.


### Hosted Probot webhook process composition

The package exports `runHostedProbotWebhookProcess({ env, Pool, app, signal, run, onReady? })`. It validates the `webhook-api` role, opens the bounded TLS PostgreSQL pool, verifies the complete migration ledger, registers `createPostgresGitHubApp` handlers backed by the durable orchestration and installation/repository registry, and only then invokes the host's readiness and HTTP lifecycle callbacks. The pool closes in a `finally` path after the host callback settles.

The supplied Probot instance must already be configured with the same GitHub App ID, private key and webhook secret present in the validated environment. The callback `run(runtime, signal)` must start and supervise the actual Probot HTTP server and settle only after graceful shutdown. The composition does not call `app.start()`, open a listener, install OS signal handlers, or claim that a webhook endpoint is reachable. Keep the HTTP adapter and Probot server startup explicit in the deployment entry point.


### Hosted one-shot PostgreSQL migration job

The package exports `runHostedPostgresMigrationJob({ env, Pool, poolOptions?, migrationsDirectory? })` for a separately supervised, one-shot release job. It validates only the `migration` role and the PostgreSQL TLS URL, creates the bounded TLS pool, checks connectivity, loads the complete packaged SQL migration set, and applies it through the advisory-locked, checksum-verifying runner. The pool is closed in a `finally` path on success or failure. This role does not require GitHub App credentials, installation IDs, worker secrets, or runner image configuration, and it does not start webhook, worker, or outbox loops.

Run this job once as a release/deployment step and require a successful exit before enabling webhook or worker traffic. The host must provide the PostgreSQL Pool driver and secret-backed `DATABASE_URL`, include the reviewed migration SQL files in the release artifact, and treat any rejected migration set or database error as a failed release. The helper does not schedule deployments, retry migrations, install OS signal handlers, or create a database.


## 8. OS signal handling and graceful shutdown

The package exports `runWithProcessSignals({ run, source? })` for Node-hosted roles. It installs `SIGINT` and `SIGTERM` listeners only when called, converts the first signal into one shared `AbortSignal`, and removes both listeners after the role promise settles (including failure). It does not call `process.exit()`, start a server, or decide how active work is drained.

Wrap the hosted role at the executable entry point:

```ts
import { runWithProcessSignals, runHostedProbotWebhookProcess, runHostedProbotHttpServer } from "@universal-cicd/github-app";

await runWithProcessSignals({
  run: signal => runHostedProbotWebhookProcess({
    env: process.env,
    Pool,
    app,
    signal,
    run: async (runtime, shutdownSignal) => {
      await runHostedProbotHttpServer({
        app,
        signal: shutdownSignal,
        host: process.env.HOST ?? "0.0.0.0",
        port: Number(process.env.PORT ?? "3000"),
        webhooksPath: process.env.WEBHOOK_PATH
      });
    }
  })
});
```

For the worker role, pass the same signal to `runHostedPostgresSandboxWorkerHost`; its worker and outbox loops share it and the pool is closed only after both settle. A role callback must not resolve immediately on signal receipt: it must stop accepting new work and await its own graceful shutdown. A second signal is intentionally idempotent rather than forcing an unsafe immediate process exit. The optional `source` is an EventEmitter-compatible signal source for tests; production defaults to Node's `process`.


### Concrete Probot HTTP listener

The package exports `runHostedProbotHttpServer({ app, signal, host?, port?, webhooksPath?, onListening? })`. It obtains the registered Probot webhook middleware through `app.getNodeMiddleware()`, binds a Node HTTP server, and resolves only after the supplied AbortSignal closes the listener. The default bind is `0.0.0.0:3000`; set an explicit port (including `0` for an OS-assigned test port) and optionally override the webhook path. The optional synchronous `onListening(address)` callback is suitable for readiness/telemetry and tests; it must not expose secrets. Requests not handled by Probot receive 404. The adapter does not install OS signal handlers, terminate active database work, or close the PostgreSQL pool; compose it inside `runHostedProbotWebhookProcess` and pass the same signal. The host remains responsible for TLS termination/reverse proxy, health/readiness endpoints and deployment networking.


### HTTP health and readiness probes

The Probot listener exposes unauthenticated, body-minimal GET probes at `/healthz` and `/readyz` by default; configure distinct absolute paths with `healthPath` and `readinessPath` if required by the platform. Liveness returns `200 { "status": "alive" }` while the listener is running. Readiness returns `200 { "status": "ready" }` after the listener has bound; because the listener is only started inside the hosted webhook callback, PostgreSQL connectivity and the complete migration ledger have already passed. On AbortSignal, the listener begins graceful close immediately and stops accepting new connections; requests already using a keep-alive connection receive `503 { "status": "shutting_down" }` for readiness and non-probe routes. New platform probes observe the listener closing (and therefore mark the instance unready) rather than relying on a response from a closed listener. Probe responses set `Cache-Control: no-store`. The adapter does not expose database details, GitHub credentials, or internal error messages. Configure the platform's startup/readiness probes against these paths; keep TLS termination and external health monitoring at the hosting layer.


### One-call hosted webhook HTTP process

For a conventional Node service, the package also exports `runHostedProbotWebhookHttpProcess({ env, Pool, app, source?, host?, port?, webhooksPath?, healthPath?, readinessPath?, onReady?, onListening? })`. This is the complete lifecycle composition for the webhook role: it installs SIGINT/SIGTERM handling, opens and verifies PostgreSQL and migrations, registers the Probot handlers, starts the HTTP listener and exposes the health/readiness probes. On the first termination signal it stops accepting new connections and waits for the HTTP server to drain/close before the webhook process closes the PostgreSQL pool. Signal listeners are removed after the role settles. The optional `source` is for deterministic tests; production defaults to Node's `process`. This helper does not provision credentials, apply migrations, configure TLS termination, or deploy the service.


### One-call hosted sandbox worker process

For a conventional Node worker service, the package exports `runHostedPostgresSandboxWorkerProcess({ env, Pool, app, worker, outbox?, source?, poolOptions?, onReady? })`. It installs SIGINT/SIGTERM handling and passes the resulting single AbortSignal into the hosted worker host, which shares it across the sandbox execution loop and installation-scoped Check Run outbox. PostgreSQL remains open until both loops have stopped; only then are signal listeners removed. The worker configuration must still provide the trusted sandbox provider, digest-pinned image, grant keys, artifact transport and installation-scoped Probot credentials. This helper does not provision infrastructure, publish runner images, apply migrations, or deploy the service.


### Worker health and readiness listener

The hosted worker process now supports an optional lightweight HTTP probe listener on port 3001 by default. Configure `healthHost`, `healthPort`, `healthPath` and `readinessPath` on `runHostedPostgresSandboxWorkerProcess`. The listener starts only after PostgreSQL connectivity and migration readiness pass, before worker/outbox loops begin. `GET /healthz` reports process liveness; `GET /readyz` reports readiness until shutdown begins. On SIGINT/SIGTERM, readiness is withdrawn and the listener drains/closes before the hosted worker closes PostgreSQL. Bind only to an interface reachable by the platform's internal probes; the listener does not provide authentication or TLS termination and must not be exposed as a public application API.


### Optional worker health probes and shutdown ordering

Set `healthEnabled: true` on `runHostedPostgresSandboxWorkerProcess` to bind an internal probe listener (default `0.0.0.0:3001`; override with `healthHost`/`healthPort`). It starts only after PostgreSQL connectivity and migration readiness pass. `GET /healthz` reports liveness and `GET /readyz` reports readiness. The feature is disabled by default to preserve existing deployments and avoid unexpected port binding. On SIGINT/SIGTERM, the adapter first withdraws readiness and drains/closes the health listener, then aborts worker/outbox loops; the shared PostgreSQL pool closes only after those loops stop. The probe listener is an internal operational endpoint, not a public API, and does not provide TLS termination or authentication.
