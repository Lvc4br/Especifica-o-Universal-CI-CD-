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

The helper intentionally does not call the GitHub API. Before wiring it into webhook handlers, the integration must have:

1. Durable webhook-delivery deduplication (the correlation identifier is not an idempotency guarantee).
2. A persistent job state machine with retry and cancellation semantics.
3. A trusted execution provider using isolated, ephemeral runners.
4. A lifecycle that updates or completes each Check Run and handles stale head SHAs.
5. Explicit GitHub App permission review. Add `checks: write` only when Check Run creation is enabled.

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
