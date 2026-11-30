# Installation-scoped Check Run Publisher Factory v1

Status: **implemented as an injectable composition factory; not connected to webhook ingestion or a worker**.

`createInstallationCheckRunPublisherFactory({ app, pool, authorizer, retryOptions })` creates a `CheckRunPublisher` for a requested installation by calling Probot's `getInstallationOctokit(installationId)`. It composes:

- Probot-managed installation-scoped Octokit client and token lifecycle.
- `GitHubCheckRunHttpTransport` with bounded safe retries.
- `PostgresCheckRunPublicationStore` with a cross-process advisory lock.
- By default the factory supplies `PostgresCheckRunPublicationAuthorizer`; a stricter host authorizer may be injected.

The PostgreSQL authorizer checks exact repository/PR/head/installation identity. Queued publication requires a persisted queued job; running publication requires the current owner, fencing generation, and unexpired lease; terminal publication requires the persisted terminal state and matching fencing generation. The factory never reads a private key, creates an app JWT, handles tokens directly, or publishes by itself. API calls happen only when the returned publisher's `publish` method is explicitly called.

## Permission boundary

Creating/updating Check Runs requires the GitHub App's Checks write permission. This factory does not add or request that permission. The app configuration remains read-only until the owner explicitly approves a permission change and reviews the production authorizer/runtime. Without the required permission, GitHub will reject write calls; this is expected fail-closed behavior.

No worker, webhook handler, execution dispatcher, or default Probot plugin invokes this factory.
