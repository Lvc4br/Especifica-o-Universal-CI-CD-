# GitHub App Runtime Composition v1

Status: **implemented as an explicit host composition helper; not invoked by the default Probot export**.

`registerGitHubAppRuntime({ app, pool, now })`:

1. Accepts a Probot instance already configured by the deployment host with webhook signature verification and secret management.
2. Accepts a PostgreSQL pool already configured by the host with TLS, bounded connections/timeouts, and credentials.
3. Checks that the required delivery/job columns and the idempotency/identity constraints from migrations 001 and 003 exist in the current schema.
4. Releases the preflight connection in every success/failure path.
5. Registers only the injectable `pull_request.opened` and `pull_request.synchronize` metadata ingestion handlers.
6. Returns the injected `PostgresOrchestrationStore` for host observability/lifecycle management.

The helper does not apply DDL, start an HTTP server, load secrets, mint tokens, register workers, publish Check Runs, request GitHub permissions, or execute code. The default export in `src/index.ts` remains passive/read-only.

Example composition:

```ts
const probot = new Probot({
  appId: requiredEnv("GITHUB_APP_ID"),
  privateKey: requiredSecret("GITHUB_PRIVATE_KEY"),
  secret: requiredSecret("GITHUB_WEBHOOK_SECRET")
});
const pool = createTlsConfiguredPgPool(requiredSecret("DATABASE_URL"));

await registerGitHubAppRuntime({ app: probot, pool });
```

The example describes host responsibilities; those host-specific secret and pool helpers are not implemented here. Apply migrations 001, 002, and 003 before deployment. Runtime preflight requires the delivery/job schema from 001 and identity columns from 003; migration 002 is required by the future lease worker.
