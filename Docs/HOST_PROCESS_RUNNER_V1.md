# Host Process Runner v1

Status: **implemented as an isolated Extension Host component; not wired to commands, webviews, GitHub App, or automatic workflows**.

## Security behavior

- Validates the execution request and current host policy.
- Requires a valid, unexpired, matching one-use grant from the host-owned grant store.
- Reserves the runner before asynchronous preflight so one runner instance cannot launch concurrent jobs.
- Resolves executable IDs through a host-owned resolver and requires an absolute, physical file path.
- Revalidates the workspace identity digest and current adapter ID/version/catalog digest after approval, then resolves the workspace root from the host-owned canonical workspace identity.
- Resolves the working directory physically and rejects paths outside the workspace, including symlink escapes.
- Receives only requested, policy-allowlisted, non-secret environment key names. Environment values come from a host-owned resolver; the process never inherits the ambient environment wholesale.
- Starts the executable with a structured argument vector and `shell: false`.
- Starts one top-level executable per invocation and enforces timeout, cancellation, stdout/stderr byte caps, and best-effort process-tree termination. Descendant process counts and CPU/memory use are not enforced by this Node-level runner.
- Stores only redacted output previews in the receipt. The host must supply a redactor.
- Consumes the approval grant synchronously before process creation; failures after consumption do not restore the grant.

## Host composition contract

The Extension Host must supply:
- The host-owned `HostApprovalGrantStore`.
- An executable resolver mapping stable executable IDs to absolute trusted binaries.
- A workspace resolver mapping the canonical workspace URI to its physical root.
- An environment resolver returning exactly the requested allowlisted keys.
- An output redactor.
- A host application version.

No resolver may be supplied by workspace JSON, a webview, a task script, or a remote webhook.

## Limits and caveats

This component is not a sandbox. A permitted executable can still access resources available to the operating-system account. OS-level isolation (container, VM, restricted account, or equivalent) remains a separate requirement for untrusted project code.

Process-tree termination is best-effort and platform-specific. Windows uses the operating-system `taskkill.exe` tree operation; POSIX uses a detached process group with TERM/KILL. This does not enforce descendant process counts, CPU/memory quotas, or eliminate path-check TOCTOU races. Production use for untrusted project code requires OS-level isolation (for example a restricted account, Job Object/cgroup, container or VM) and tests on each target OS.

The runner is deliberately not connected to the existing PowerShell engine, GitHub App, webhook handlers, or VS Code commands. A separate integration review must verify adapter catalog integrity, approval UI fidelity, grant consumption, platform termination behavior, and isolation before activation.

## Tests

Tests exercise real child processes for no-shell argument handling, bounded/redacted output, one-use grant enforcement, policy denial, physical workspace containment, timeout termination, environment isolation, and single-runner concurrency.
