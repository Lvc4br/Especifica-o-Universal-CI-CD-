# GitHub App Webhook Ingestion v1

Status: **implemented as an injectable Probot plugin; the default app entry point remains read-only**.

## Supported events

- `pull_request.opened`
- `pull_request.synchronize`

The ingestor validates installation ID, repository ID/name, PR number, and a full head SHA. It hashes the complete parsed webhook payload (bounded to 1 MB) and creates a deterministic delivery fingerprint. The payload itself is never persisted or logged.

The ingestor calls the existing atomic `enqueueJob` / `enqueueDeliveryAndJob` path. A redelivery produces a duplicate disposition; a new delivery for an already-known repository/PR/head produces a stale/duplicate-job disposition. Storage failures propagate so Probot can fail the webhook request and GitHub can redeliver it.

## Database migration

Apply migrations in order:

1. `001_orchestration.sql`
2. `002_job_leases.sql`
3. `003_job_installation_identity.sql`

Migration 003 adds nullable `installation_id` and `repository_id` fields to queued jobs with positive-value constraints. It is safe to reapply.

## Authentication boundary

The plugin factory is designed to be registered by the production Probot host after Probot's webhook signature verification. The default export in `src/index.ts` does not register ingestion handlers and remains read-only until a runtime explicitly injects a durable `OrchestrationStore`.

## Explicit non-goals

- No workflow or pull-request code is executed.
- No Check Run is created or updated.
- No comments, GitHub Actions dispatches, deployments, or repository writes occur.
- No additional GitHub App permissions are requested.
- No token is minted by the ingestor.
