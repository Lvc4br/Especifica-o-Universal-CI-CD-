# Docker Sandbox — Snapshot Approval and Lifecycle Integration V1

Status: integration design plus disconnected host-side prototypes for input resolution, snapshot materialization, lifecycle registry, V2 approval/coordinator, and a snapshot-only Docker mount path. Command integration and security release gates remain incomplete; this document does not authorize Docker execution.

## 1. Non-negotiable gate

The live workspace must never be mounted into an execution container. The current provider mounts the workspace read-only, which still exposes every readable file, including credentials. Keep both existing fail-closed checks unchanged:

- provider capability remains `secretAccess: "workspace-files-readable"`;
- coordinator rejects it with `provider-workspace-files-may-expose-secrets`;
- VS Code command returns `SANDBOX_WORKSPACE_SECRET_FILTER_UNAVAILABLE` before workflow selection or approval.

Do not weaken any gate based on a scanner, filename filter, read-only mount, or this design.

## 2. Trust boundaries and ownership

Only host-owned code may:
1. load and validate the adapter catalog and its digest;
2. resolve an adapter's declared input policy into an exact relative-path list;
3. materialize, verify, retain, and delete a snapshot;
4. construct the immutable execution request and approval preview;
5. resolve a snapshot handle to a host-only directory immediately before provider execution.

Workflow files and repository code are untrusted. An adapter cannot request additional files after approval, and container output cannot mutate the approved input manifest.

The Docker daemon, host kernel, and host-side VS Code extension remain in the trusted computing base. Docker is not a VM boundary.

## 3. Adapter input contract

Extend the trusted adapter catalog in a separately versioned schema revision. Each executable adapter must declare an `inputs` object with:

- `include`: non-empty, bounded list of repository-relative POSIX glob patterns;
- `required`: optional subset of explicit paths that must exist;
- `exclude`: optional additional deny patterns; exclusions never override global sensitive-path rules;
- `maxFiles`, `maxFileBytes`, `maxTotalBytes`: positive bounded integers;
- `fileTypes`: explicit text/binary policy; V1 should allow UTF-8 text only.

Patterns are interpreted by trusted host code with a documented deterministic glob implementation. Reject absolute paths, traversal, backslashes, drive/UNC paths, control characters, non-NFC names, case-fold collisions, symlinks, junctions/reparse points, hard links, special files, and paths outside the canonical workspace. Do not treat a broad pattern such as `**/*` as safe merely because it is declared: the resolved file list must still pass all global filters and limits.

The adapter catalog's canonical digest covers the input declaration. The adapter runtime image and entrypoint remain independently pinned and allowlisted.

## 4. Execution request and approval binding

Do not put an absolute host temp path into `ExecutionRequest`. Add a versioned optional/required snapshot reference in a new execution-request protocol revision (do not silently change protocol V1):

```json
{
  "snapshot": {
    "protocolVersion": "1",
    "snapshotId": "host-generated-opaque-uuid",
    "manifestDigest": "sha256-hex",
    "fileCount": 12,
    "totalBytes": 34567
  }
}
```

The manifest digest is computed from a canonical, bytewise-sorted manifest containing snapshot ID, exact relative paths, byte sizes, and per-file SHA-256 hashes. The request digest must cover the complete snapshot reference. The grant therefore binds the snapshot identity and digest through the existing stable request serialization and single-use approval grant.

The approval preview must display:
- adapter ID/version and pinned runtime image digest;
- exact included relative paths (bounded display with an explicit overflow count);
- total file count and bytes;
- manifest digest (short display plus copyable full value);
- all existing actions, arguments, working directory, limits, and warnings.

Never show secret file contents. Any change to selected paths, file bytes, adapter catalog, runtime image, action, or policy creates a different request digest and requires a new approval.

## 5. Host-side snapshot registry

Introduce a host-owned in-memory registry shared by the VS Code command, coordinator, and provider. It maps opaque `snapshotId` values to immutable snapshot handles and lifecycle state:

- `prepared`: materialized and verified, awaiting approval;
- `approved`: bound to the exact request digest and grant;
- `executing`: atomically leased by one execution attempt;
- `consumed`: execution finished; cleanup required;
- `cleaned`: directory removed and registry entry invalidated;
- `failed`: integrity/lifecycle error; cleanup attempted and execution denied.

Registry requirements:
- reject unknown, expired, duplicate, or concurrently leased IDs;
- bind each handle to workspace identity digest, adapter ID/version, catalog digest, manifest digest, and request digest;
- never expose its absolute path to workflow documents, extension commands, approval JSON, receipts, logs, or container environment;
- use one-time state transitions and idempotent cleanup;
- expire prepared snapshots after a short bounded TTL, including approval denial/cancellation;
- clean abandoned snapshots on extension activation and shutdown where possible; report cleanup failures rather than claiming guaranteed cleanup.

The registry is process-local for V1. A host restart invalidates every handle and all pending grants; orphan cleanup must only remove directories whose ownership marker and parent location are verified.

## 6. Required execution sequence

1. Validate workflow graph, policy, adapter catalog, and runtime mapping.
2. Resolve exact adapter inputs using host-side filesystem inspection.
3. Materialize the snapshot into a fresh host-owned directory. Reject the whole operation on any unsupported filesystem condition, scanner finding, source mutation, or limit violation.
4. Verify the completed snapshot and compute the immutable manifest digest.
5. Build the versioned execution request containing only the opaque snapshot reference and digest metadata.
6. Show the full approval preview; on denial, cancellation, timeout, or modal error, clean the prepared snapshot.
7. Consume the one-time grant and atomically lease the snapshot. Re-check request/grant/snapshot bindings.
8. Verify the snapshot immediately before Docker start. If any check fails, do not invoke Docker.
9. Mount only the snapshot directory read-only at `/workspace`; never mount the original workspace, user home, temp parent, Docker socket, or arbitrary host path.
10. After the container stops, verify the snapshot again, invalidate the lease, remove the container, and clean the snapshot. Any cleanup or integrity failure is a failed execution, not a successful receipt.
11. Return a receipt bound to the approved request digest. Do not include host temp paths.

The command must clean the snapshot in a `finally` path covering approval errors, provider errors, cancellation, timeout, and receipt-validation failures. The registry is a second cleanup defense, not a replacement for structured cleanup.

## 7. Provider contract changes

Replace the provider's workspace-root resolution with a trusted snapshot resolver. The provider receives a request plus a host-only snapshot lease supplied by the coordinator; it must not derive a directory from request-controlled strings.

Before building Docker arguments:
- resolve the opaque ID through the registry;
- compare every bound field against the request and consumed grant;
- verify the exact snapshot tree and manifest digest;
- ensure the resolved directory is under the registry's dedicated private parent;
- reject links, hard links, special files, unexpected files/directories, and metadata/content changes;
- compute the container workdir only from a validated relative path inside the snapshot.

The only bind mount is the verified snapshot directory, read-only. The existing network, capability, user, resource, tmpfs, and cleanup restrictions remain in force. A successful provider capability may report `secretAccess: "disabled"` only after this entire path is implemented and independently tested; the heuristic scanner alone is never sufficient.

## 8. Materializer hardening still required

Before integration, extend verification to reject hard-linked files in the snapshot itself, inspect and compare the complete directory tree (including unexpected empty directories), and validate restrictive directory/file permissions on supported POSIX hosts. On Windows, use restrictive ACLs; POSIX mode bits are not an ACL substitute.

The current path-based Node APIs do not eliminate every parent-directory replacement/TOCTOU race on every supported platform. Prefer descriptor-relative operations and no-follow semantics where available. Where the platform cannot provide the required guarantee, fail closed or use a separately reviewed native helper. Do not describe metadata checks as eliminating TOCTOU.

The content scanner is heuristic and will miss unknown, encoded, split, encrypted, or innocuously named credentials. V1 therefore requires explicit adapter inputs, global path exclusions, and review of the residual risk. Do not promise that scanning proves a file is secret-free.

## 9. Test and release gates

Unit and adversarial tests must cover:
- adapter input schema, invalid glob syntax, glob expansion determinism, required/missing inputs, and catalog digest changes;
- exact approval display and request-digest binding for snapshot ID, path set, file hashes, and limits;
- unknown, expired, replayed, mismatched, and concurrently leased snapshot IDs;
- approval denial/cancellation/modal failure and cleanup;
- source symlink/junction/reparse-point/hard-link races and replacement during reads;
- snapshot hard links, injected files/directories, permission changes, tampered manifests, and content changes;
- cleanup failures, process termination, extension shutdown/restart, and orphan cleanup;
- Docker argument assertions proving only the snapshot path is mounted;
- Windows and Linux CI, plus isolated real Docker integration tests.

Keep Docker execution blocked until all gates pass, a security review is complete, and the PR is explicitly reviewed. A green mocked CI run does not attest to Docker Desktop or host isolation.

## 10. Host-side registry prototype status

A process-local `WorkspaceSnapshotRegistry` prototype now implements prepared, approved, executing, consumed, cleaned, and failed lifecycle states. It binds workspace identity, adapter ID/version, catalog digest, manifest digest, request digest, and grant ID; rejects duplicate IDs and concurrent/replayed leases; expires prepared/approved entries; and provides explicit finish/fail cleanup operations. When configured with a private root, registration resolves both root and snapshot directory before enforcing containment.

The registry is not yet connected to `createHostApprovalService`, `ExecutionCoordinator`, or `DockerSandboxProvider`. It is not a substitute for an approval grant, and its existence does not change provider capabilities. In particular, no execution request V1 or approval digest format has been changed.

## 11. Versioned snapshot-bound authorization contract prototype

Separate V2 contracts and JSON Schemas have been added without changing the V1 definitions:

- `shared/contracts/execution-request-v2.schema.json` requires an opaque snapshot reference containing protocol version, UUID, manifest digest, file count, and total bytes.
- `shared/contracts/approval-grant-v2.schema.json` requires the snapshot UUID and manifest digest in addition to the normal single-use grant bindings.
- `validateExecutionRequestV2` reuses the V1 field validation after validating the additional snapshot reference; `validateApprovalGrantV2` applies the same compatibility pattern for grants.
- V1 validators remain strict and do not accept the V2-only fields.

These are data contracts only. The existing V1 broker, orchestrator, coordinator, provider, and receipt lifecycle do not issue or consume V2 grants yet. Do not send V2 requests through V1 execution services or treat schema validity as approval.

A host-side `createExecutionRequestV2Digest` helper validates V2 and hashes its canonical JSON, including every snapshot reference field. Tests assert that changing the snapshot ID, manifest digest, or declared counts changes the digest. This helper does not issue a V2 grant or make the existing V1 coordinator accept V2.

A separate `SnapshotExecutionApprovalBroker` prototype now presents the exact snapshot ID, manifest digest, file count, and byte count in its approval summary. It clones and canonically snapshots the request and policy before showing the modal, rejects mutation while the modal is open, issues a V2 grant bound to the snapshot metadata, and consumes each grant before validating all bindings. Tests cover explicit approval, denial, mutation, manifest mismatch, and replay. This broker is not connected to the production V1 workflow orchestrator or provider.

A disconnected `SnapshotExecutionCoordinator` V2 prototype now sequences V2 grant consumption, registry lease acquisition, pre-provider and post-provider snapshot verification, receipt binding to the V2 request digest, and lease cleanup. It rejects providers whose declared capabilities still expose workspace files. Tests cover the successful lease path, capability rejection before grant consumption, provider failure, and receipt mismatch. This coordinator accepts a snapshot-aware provider interface; the existing Docker provider has not been adapted and no live execution path uses it.

The V2 coordinator also canonical-clones and deep-freezes the request and policy before grant consumption, and freezes the provider capability declaration at construction. A provider cannot mutate the approved request object after the coordinator validates its digest.

## 12. Snapshot-only Docker mount path prototype

The existing `DockerSandboxProvider` now exposes a separate V2 adapter method that validates the V2 request, matches snapshot ID/manifest digest/file count/bytes against the host-only lease, resolves the working directory relative to the snapshot, and builds Docker arguments with exactly the snapshot directory as the sole bind mount. It verifies the lease immediately before Docker start and retains the existing pinned-image, networkless, read-only-root, non-root, capability-drop, process/memory/CPU, tmpfs, timeout, output-cap, and container-cleanup controls.

The legacy V1 `execute` method and its capability declaration remain unchanged. Importantly, the V2 adapter still reports `secretAccess: workspace-files-readable`: the path/content scanner is heuristic and cannot prove that selected files contain no secrets. Therefore the V2 coordinator rejects this provider adapter today. This is intentional fail-closed behavior, not an execution-ready claim. The VS Code command does not construct or invoke the V2 path.
