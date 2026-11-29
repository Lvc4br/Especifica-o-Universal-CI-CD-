# Trusted Execution Request Builder v1

Status: **implemented as a host-side request builder used by the opt-in host execution coordinator**.

## Purpose

The builder creates an immutable authorization request from one selected step in a validated Universal Workflow Graph 1 document. It is a proposal for host approval, not permission to execute.

## Trust boundaries

- The graph is untrusted input and must pass `validateWorkflowGraph`.
- The selected job must exist and the selected step ID must resolve to exactly one step across the entire graph.
- The adapter is resolved by `loadTrustedAdapterCatalog` from the catalog staged inside the installed extension package. A step must match exactly one catalog tool/argument entry; ambiguous matches are rejected. The graph's `run.executable`, `run.args`, `run.cwd`, and `run.env` values are never copied into the request.
- The adapter supplies the stable executable ID and fixed argument vector through trusted host code. The catalog SHA-256 digest and adapter version are bound into the request.
- Adapter ID must be allowed by the host policy. Adapter version and catalog digest are bound into the request.
- The working directory is resolved physically with `realpath` and must remain inside the physical workspace root. Symlink escapes are rejected.
- Environment key names are adapter-owned and must be allowlisted by host policy. Environment values and secrets are never copied.
- Network, secrets, and workspace writes must remain disabled. Tool execution requires explicit approval.
- Timeout and output limits are capped by host policy; process count is fixed to one for this builder profile.
- The source graph and final request receive SHA-256 digests using canonical JSON.

## API boundary

`buildTrustedExecutionRequest` accepts the validated graph candidate, selected job/step IDs, host workspace identity, host policy, and a trusted adapter resolver. The adapter resolver and adapter implementation must be supplied by the Extension Host; workspace JSON and webviews must never provide these functions.

The result contains an `ExecutionRequest` and its digest. The builder itself does not issue an approval grant or spawn a process. The host execution coordinator supplies the approval dialog and invokes the local runner after approval; neither is connected to the PowerShell engine or remote GitHub workflows.

## Required next controls

Before any execution integration:
1. Build a host-owned adapter catalog loader with immutable version/digest verification.
2. Ensure the approval preview displays the exact executable ID, argument vector, working directory, environment key names, and limits.
3. Revalidate workspace identity, graph digest, adapter catalog digest, and policy revision immediately before approval and execution.
4. Consume one-use grants atomically in the host before process creation.
5. Add process isolation, process-tree cancellation, output caps, timeouts, and receipt redaction.
6. Test the actual runner separately; approval is not a sandbox.

## Tests

The builder tests cover invalid graphs, missing selections, duplicate step IDs, unapproved adapters, elevated policies, disallowed environment keys, physical workspace escapes, symlink escapes, timeout caps, and the guarantee that untrusted graph executable/arguments/environment values are not copied.
