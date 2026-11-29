# GitHub App Webhook Ingestion v1

Planned host-side ingestion of `pull_request.opened` and `pull_request.synchronize` into the durable orchestration queue.

Security boundary:
- Probot remains responsible for authenticating GitHub webhook signatures before plugin handlers run.
- The ingestion layer validates only the expected event shape and extracts repository/PR/head metadata.
- Delivery deduplication and job insertion must use the existing atomic `enqueueDeliveryAndJob` store operation.
- Ingestion only queues metadata. It does not execute workflow code, publish Check Runs, comment, dispatch Actions, or deploy.
- The default Probot entry point remains read-only until the server injects a durable store.