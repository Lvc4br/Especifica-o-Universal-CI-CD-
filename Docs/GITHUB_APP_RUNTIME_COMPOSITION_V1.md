# GitHub App Runtime Composition v1

Planned composition root for an already-configured Probot instance and an injected PostgreSQL pool.

Runtime startup must fail closed if migrations 001 and 003 are absent. It does not apply migrations automatically, create a Probot server, load secrets, mint tokens, or enable Check Run writes.

The host explicitly calls the composition function to register the injectable pull request ingestion plugin. The default export remains passive/read-only.