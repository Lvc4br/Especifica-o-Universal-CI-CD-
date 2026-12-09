# ADR: Isolated GitHub App worker provider

- Status: **Accepted as the security target; concrete provider not yet selected**
- Scope: GitHub App worker execution for pull-request-controlled source code
- Related contract: `src/isolated-runner.ts`

## Context

The GitHub App now has authenticated worker ingress, durable leases, signed and
single-use Execution Grants, heartbeat cancellation, and an
`IsolatedRunnerProvider` contract. Those controls authorize *which job* may
run; they do not isolate untrusted code. A provider must enforce the boundary
at the operating-system / virtual-machine layer.

The current provider interface is intentionally not described as a sandbox.
No production runner is enabled by this decision record.

## Decision

The production target is one **ephemeral, single-tenant VM or microVM per job**,
created for one exact repository + pull-request head SHA + lease generation.
The VM is destroyed after completion, timeout, cancellation, or lease loss.

A container runtime may be used *inside that disposable VM* as defense in depth.
A shared, long-lived Docker daemon on the control-plane host is not an
acceptable isolation boundary for hostile pull-request code.

The control plane and worker supervisor remain outside the guest. The guest
receives only the minimum job input needed to execute the granted capabilities.
It must never receive GitHub App private keys, installation tokens, worker HMAC
secrets, database credentials, signing keys, or reusable control-plane
credentials.

## Required execution sequence

1. Verify the Ed25519 Execution Grant and its exact worker, job, repository,
   PR number, head SHA, lease generation, policy digest, and capability set.
2. Confirm the lease is active before provisioning. Bind the VM identity to
   that job and fencing generation.
3. Resolve and fetch the exact requested head in a trusted checkout component.
   Do not execute repository scripts during checkout. Private-repository
   credentials, if needed, stay in that trusted component and are discarded
   before source is transferred into the guest.
4. Provision a fresh VM from an immutable, digest-pinned runner image.
5. Transfer only the checked-out source and non-secret job metadata. Do not
   mount the host filesystem, Docker socket, control-plane sockets, or secret
   directories into the guest.
6. Enforce CPU, memory, disk, process-count, and wall-clock limits outside the
   guest. Deny inbound networking and default-deny outbound networking.
   Any explicitly allowed network capability must be separately represented
   in policy and enforced by the host, not merely by guest configuration.
7. Execute only the capabilities in the verified grant. Do not interpret
   arbitrary user-supplied command strings as privileged host commands.
8. Stream bounded logs and collect bounded outputs. Treat all output, generated
   files, annotations, and artifacts as untrusted until validated by the
   control plane.
9. On cancellation, timeout, lease expiry, or fencing-generation change,
   terminate the VM from the supervisor and wait for confirmed shutdown.
10. Persist a trusted result/artifact bound to the original job and lease.
    Destroy the VM and its disks; verify cleanup even when execution fails.

## Non-negotiable isolation controls

- Fresh VM/microVM per job; no cross-job workspace or disk reuse.
- No privileged containers, host PID/network namespaces, host mounts, or
  container-runtime socket access.
- No secrets or long-lived credentials in guest environment variables,
  files, process arguments, logs, or artifacts.
- Immutable, digest-pinned images and controlled image updates.
- Host-enforced resource quotas and execution deadlines.
- Default-deny network egress, including metadata endpoints and private
  control-plane networks.
- Supervisor-owned cancellation and cleanup that cannot be disabled by the
  guest process.
- Separate control-plane identity from guest workload identity.
- Audit records for grant ID, lease generation, image digest, VM ID, limits,
  start/end, termination reason, and cleanup result; never log credentials.

## Relationship to the existing VS Code Docker sandbox

The repository also contains a separate local VS Code execution provider:
`integrations/vscode/src/dockerSandboxProvider.ts`. It is designed for
user-approved local adapter execution, not for the GitHub App's multi-tenant
remote worker pool.

Its current provider contract explicitly reports
`secretAccess: "workspace-files-readable"`: a read-only bind mount still lets
the container read every file in the mounted workspace. The local snapshot
approval/lifecycle design in
`Docs/DOCKER_SANDBOX_SNAPSHOT_APPROVAL_LIFECYCLE_V1.md` therefore requires
the original workspace mount to remain blocked until a verified, host-owned,
filtered snapshot is implemented and bound to approval. That document also
states that Docker's host kernel/daemon remain in the trusted computing base.

Consequently:

- Do not reuse `DockerSandboxProvider` as the remote GitHub App worker.
- Do not weaken the local `provider-workspace-files-may-expose-secrets` or
  `SANDBOX_WORKSPACE_SECRET_FILTER_UNAVAILABLE` fail-closed gates.
- Completing the local snapshot workflow does not satisfy the remote
  single-tenant VM/microVM requirement in this ADR.
- A future shared adapter catalog may be reused only as validated metadata;
  runtime execution, credentials, isolation, filesystem access and lifecycle
  must remain separate trust domains.

## Provider choices not approved by this ADR

- A Vercel Function or ordinary serverless function is not, by itself, an
  isolated arbitrary-code runner. It may host control-plane HTTP endpoints,
  subject to platform limits, but must not be treated as the VM boundary.
- A persistent shared Docker host is not an acceptable hostile-code boundary.
- A GitHub Actions workflow is not automatically a substitute for this
  provider: its token permissions, secrets exposure, runner tenancy, artifact
  trust, and cancellation semantics must be reviewed as a separate design.
- The TypeScript provider interface and its tests are contracts, not evidence
  that any VM, container, or microVM is actually provisioned.

## Acceptance tests before enabling production execution

- A job cannot start with a missing, expired, replayed, revoked, or mismatched
  grant; no VM is created in those cases.
- The guest checks out exactly the authorized head SHA, including when the PR
  head changes during queueing.
- A hostile test job cannot read host files, control-plane credentials,
  installation tokens, signing keys, worker secrets, or another job's data.
- Network tests prove inbound isolation and default-deny egress, including
  cloud metadata and private address ranges.
- CPU, memory, disk, process, and wall-clock limits are enforced by the host.
- Cancellation and lease fencing terminate the VM even if the guest ignores
  signals or attempts to daemonize child processes.
- Provider startup failure, supervisor restart, network partition, and cleanup
  failure are reconciled without silently reusing an old VM.
- Artifacts and logs are bounded, schema-validated, and bound to the same job,
  head SHA, grant, and lease generation.
- Repeated and concurrent dispatches cannot create two active VMs for the
  same lease generation.

## Consequences / remaining work

The current `IsolatedRunnerProvider` contract can be implemented against this
target, but production execution remains disabled until a provider and its
infrastructure are selected, provisioned, threat-modeled, and tested against
the acceptance list above. The current Vercel + GitHub setup does not, by
itself, establish this isolation boundary.
