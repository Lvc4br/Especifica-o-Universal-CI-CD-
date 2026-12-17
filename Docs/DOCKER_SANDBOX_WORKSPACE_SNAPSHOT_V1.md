# Docker Sandbox — Workspace Snapshot V1

Status: design specification plus disconnected host-side prototype. It does not authorize enabling Docker execution.

## 1. Security objective

Never mount the user's live workspace. Mount only a host-created, immutable, per-execution snapshot containing the minimum declared inputs for the approved adapter and workflow step. A read-only bind mount is not a secret boundary: code can read every file mounted into it. Filename filters alone cannot prove a workspace contains no credentials.

## 2. Current fail-closed behavior

The provider reports `secretAccess: "workspace-files-readable"`; the coordinator rejects it with `provider-workspace-files-may-expose-secrets`. The VS Code command blocks before workflow selection and approval with `SANDBOX_WORKSPACE_SECRET_FILTER_UNAVAILABLE`. Keep both gates until this specification is implemented, tested, and reviewed. Never change the capability to `secretAccess: "disabled"` merely because filename filters or a secret scanner were added.

## 3. Snapshot contract

Every attempt receives a unique temporary directory with restrictive host permissions and a manifest containing:
- protocol version, unique snapshot ID, canonical source workspace identity;
- exact normalized relative paths, byte sizes, and SHA-256 digests;
- aggregate byte count and file count;
- exclusions/rejection reasons (never file contents);
- creation time and deterministic snapshot digest.

Compute the snapshot digest from a sorted canonical manifest. Keep the manifest host-side and immutable until cleanup completes.

## 4. Input selection and filtering

1. Resolve every candidate against the canonical workspace root.
2. Reject absolute paths, traversal, alternate separators, NUL/control characters, case-collision ambiguities, and paths outside the root.
3. Reject symlinks, junctions/reparse points, sockets, FIFOs, devices, and all non-regular files. Never follow links during traversal or copying.
4. Open source files without following links where supported; compare file identity and metadata before/after reading to detect replacement races.
5. Enforce per-file, aggregate-size, file-count, and traversal-depth limits.
6. Exclude VCS internals, dependency caches, build outputs, credential stores, private keys, certificates, environment files, package-manager auth files, cloud credentials, kube configs, Terraform variable/state files, and equivalent known sensitive locations.
7. Run content-based secret detection over included text files. Binary files require explicit adapter input declarations and size limits.
8. Any detected secret, ambiguous path, unsupported filesystem condition, scanner error, or source mutation aborts the entire snapshot. Never mount a partial snapshot.
9. Never copy host environment variables, credential helpers, SSH agents, sockets, Docker sockets, or host home directories.

Known filename patterns and scanners are defense-in-depth, not proof that arbitrary source files are secret-free. Require an explicit trusted input manifest for each adapter/step; implicit "copy the whole project" mode is prohibited.

## 5. Adapter input declarations

Each trusted adapter version declares accepted path patterns and file types, required/optional inputs, generated outputs needed by later steps, and maximum file count/total bytes. The planner resolves these declarations into an exact path manifest before approval. Approval displays included/excluded paths, total size, and snapshot digest. Any manifest/digest change invalidates the grant. Adapters cannot expand the manifest from inside the container.

## 6. Materialization and integrity

- Copy only manifest files into a fresh directory; never use recursive copy APIs that follow links.
- Create restrictive destination permissions; do not preserve source ownership, ACLs, extended attributes, or executable bits unless explicitly required.
- Hash while copying; compare to the manifest; rescan the completed snapshot and recompute its deterministic digest.
- Mount read-only; verify digest immediately before container start and after exit.
- Any mismatch aborts execution and invalidates the receipt.

## 7. Docker mount and lifecycle

- Mount only the snapshot at a fixed path, read-only.
- Never mount the original workspace, home directory, arbitrary host temp paths, Docker socket, or other host paths.
- Keep scratch writes inside bounded tmpfs mounts; use a unique container name per attempt.
- On success, failure, timeout, cancellation, worker loss, or host shutdown, stop/remove the container and delete the snapshot.
- Cleanup failure is an execution failure. Do not claim cleanup is guaranteed unless verified.
- Docker daemon and host kernel remain trusted computing base; Docker containers are not equivalent to a VM, gVisor, or Kata Containers.

## 8. Adversarial test matrix

Test: .env and nested credentials; private keys/certificates; cloud, package-manager and Terraform credentials; secrets embedded in innocuously named or extensionless files; symlinks/junctions/loops/dangling links and replacement races; traversal/mixed separators/Unicode normalization/case collisions/Windows drive and UNC paths; hard links/special files/oversized files/deep trees/file-count exhaustion; source mutation during copying; manifest tampering and digest mismatch; concurrent attempts; cancellation at every lifecycle phase; Docker daemon and cleanup failures. Assert no original workspace/home path, host environment value, socket, or secret is passed through Docker arguments or mounts.

## 9. Enablement gate

Enable execution only after adapter declarations and snapshot implementation are complete; adversarial tests pass on Windows and Linux; CI includes snapshot and real Docker integration tests in an isolated environment; security review confirms residual risks; provider capability accurately describes verified behavior; and approval UI/docs explain the boundaries.

Until then, preserve the coordinator and command-level fail-closed gates.
## Implementation status — prototype only

A host-side materializer prototype now exists at `integrations/vscode/src/workspaceSnapshot.ts`, with focused tests in `integrations/vscode/test/workspace-snapshot.test.cjs`. It accepts only explicit relative paths, rejects known sensitive path patterns, scans a small set of common secret indicators, rejects binary/non-UTF-8 inputs and symlinks, applies size limits, writes restrictive files, and verifies file hashes plus the exact snapshot tree.

**This prototype is not yet a security boundary and is not wired into Docker execution.** In particular, Node's path-based filesystem APIs cannot eliminate every parent-directory replacement/TOCTOU race on every supported platform; the content scanner is heuristic; and the manifest is not yet bound into the approval request digest or adapter catalog contract. The Docker provider still mounts the live workspace and continues to declare `workspace-files-readable`; both fail-closed gates must remain. Do not change the capability or enable execution based on this prototype.


The prototype also rejects hard links in source inputs and in the materialized snapshot, case-fold collisions, non-NFC paths, Windows reserved device names, and validates manifest structure before verification. Verification compares the exact file and directory trees (including unexpected empty directories), checks snapshot file link counts, and checks POSIX read-only permission bits for the root, nested directories, and files. On Windows these mode bits are not a substitute for restrictive ACLs, which remain unimplemented. This remains a prototype and the Docker read-only mount plus pre/post digest checks are still required.

### Additional manifest verification hardening

The prototype verifier now independently rejects manifests whose paths are duplicated, case-colliding, non-bytewise-sorted, or point to known sensitive locations. It also enforces per-file and aggregate size ceilings while validating the manifest, rather than relying only on the creation path. Focused tests cover duplicate-path, sensitive-path, and oversized-entry tampering. This is defense-in-depth only; it does not change the prototype's non-security-boundary status or enable Docker execution.

### Snapshot tree and hard-link verification update

The disconnected verifier now rejects hard-linked files created inside the snapshot, checks exact expected directories as well as files (so injected empty directories are detected), and validates POSIX permission bits for the root, nested directories, and files. Tests cover snapshot hard-link tampering, unexpected empty directories, and root permission changes. Windows ACL enforcement and elimination of all filesystem TOCTOU races remain unresolved; the provider remains blocked.
