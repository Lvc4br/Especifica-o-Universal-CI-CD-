# Host Execution Coordinator v1

Status: **implemented as a host-only composition layer; not registered as a VS Code command or automatic workflow**.

## Flow

1. The host snapshots and validates the untrusted Workflow Graph.
2. It resolves exactly one selected step through the packaged trusted adapter catalog, matching exact executable/argument pairs and rejecting ambiguity.
3. The adapter supplies its executable ID, immutable version/catalog digest, argument construction, working directory, environment key names, and side-effect metadata.
4. The builder creates a canonical, digest-bound ExecutionRequest.
5. The approval service revalidates policy and workspace/catalog context, displays an exact preview, and asks the user.
6. After approval, the coordinator passes the immutable request and current host policy to the local runner.
7. The runner finds and consumes the matching one-use grant inside the shared host store; grant IDs are never passed through workspace input or exposed to webviews.
8. The runner executes with no shell, minimal environment, physical path checks, bounded output, timeout, cancellation, and receipt redaction.

## Composition rules

- The grant store is created by the trusted Extension Host and injected into both approval service and runner.
- `consumeForRequest` matches the canonical request digest and atomically removes the one-use grant.
- Duplicate pending grants for the same request are rejected.
- The approval service rechecks policy and host context after the asynchronous modal.
- The coordinator reads policy again before the runner starts. If runner preflight fails, pending grants are revoked.
- The coordinator exposes only status and the resulting execution receipt; it does not expose grant issuance or grant IDs as capabilities.

## Not enabled automatically

The coordinator is not wired to existing `run` commands, webviews, the PowerShell engine, GitHub App webhooks, or remote workers. It is an internal host API that requires a deliberate command/UI integration and a separate security review.

## Remaining launch controls

- The packaged adapter catalog loader verifies schema, unique IDs, safe variant markers, exact command/argument mappings, and a SHA-256 digest. The host must still resolve executable IDs through an explicit trusted binary map.
- The approval UI must be manually reviewed in the VS Code Extension Development Host.
- The executable resolver must map IDs only to trusted, absolute binaries.
- Environment providers must expose only non-secret allowlisted keys.
- Process-tree termination must be validated on Windows, Linux, and macOS.
- Untrusted project code requires OS/container/VM isolation; user approval alone is not a sandbox.
- The GitHub App must remain unable to execute PR code and must not receive additional write permissions until a separate review.
