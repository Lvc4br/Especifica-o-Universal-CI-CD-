# ADR: Isolated GitHub App worker provider

- Status: **Accepted security target; Vercel Sandbox selected as the first provider candidate, integration and production approval pending**
- Scope: GitHub App worker execution for pull-request-controlled source code
- Related contract: `src/isolated-runner.ts`

## Context

The GitHub App now has authenticated worker ingress, durable leases, signed and
single-use Execution Grants, heartbeat cancellation, and an
`IsolatedRunnerProvider` contract. Those controls authorize *which job* may
run; they do not isolate untrusted code. A provider must enforce the boundary
at the operating-system / virtual-machine layer.

The current provider interface is intentionally not described as a sandbox.
Vercel Sandbox is the preferred first implementation candidate because it provides a dedicated Firecracker microVM per sandbox and host-enforced egress policies. The repository now contains an injectable provider, a tested structural binding for the real `@vercel/sandbox` v5 API, a bounded fork-aware GitHub exact-SHA source resolver, a composition helper, a fixed-entrypoint approved-executor adapter, a capability-scoped PowerShell CLI command, and the PowerShell runner entrypoint source. The SDK is an optional peer dependency and is not loaded by deployments that do not enable remote execution. These are tested integration components, not a deployed worker: the runner image/toolchain, production dispatch composition, live provisioning, crash reconciliation and provider-level adversarial acceptance evidence remain absent. No production runner is enabled.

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
   The implemented `GitHubTrustedSourceResolver` checks that the PR is open and
   that its head SHA matches the signed grant before and after source transfer.
   It reads from the PR's actual `head.repo.full_name` (including forks),
   resolves commit/tree/blob objects through the GitHub App installation API,
   verifies Git blob object hashes, and rejects symlinks, submodules, truncated
   trees, unsafe paths and bounded-size violations. The installation must be
   able to read the source repository; missing/deleted or inaccessible forks
   fail closed. Do not execute repository scripts during checkout. Private-
   repository credentials stay in the trusted component and are never sent
   into the guest.
4. Provision a fresh VM from an immutable, digest-pinned runner image.
5. Transfer only the checked-out source and non-secret job metadata. Do not
   mount the host filesystem, Docker socket, control-plane sockets, or secret
   directories into the guest.
6. Enforce CPU, memory, disk, process-count, and wall-clock limits outside the
   guest. Deny inbound networking and default-deny outbound networking.
   Any explicitly allowed network capability must be separately represented
   in policy and enforced by the host, not merely by guest configuration.
7. Execute only the capabilities in the verified grant. The implemented
   `createVercelSandboxApprovedExecutor` invokes a fixed
   `/opt/uci/bin/uci-runner` image entrypoint with capability IDs as separate
   arguments; it does not invoke a shell or accept PR-supplied commands. The
   PowerShell runner source and the `execute-capability` engine command are
   implemented. The image must still package the entrypoint at
   `/opt/uci/bin/uci-runner`, include the engine/modules under
   `/opt/uci/engine`, and provide reviewed capability handlers and a
   preinstalled toolchain before production activation.
8. Stream bounded logs and collect bounded outputs. The approved executor now
   retains each capability's bounded stdout/stderr and exit code in the
   supervisor result, preserving capability identity and execution order.
   This is raw guest-controlled text only: it is not a normalized diagnostic,
   trusted Quality Gate artifact, or publication payload. A host-side parser
   The runner now emits a strict JSON envelope; the host-side
   `createTrustedQualityGateArtifactBuilder` validates its schema, capability
   binding, exit codes, diagnostic contracts, output bounds and sequence. It
   evaluates diagnostics with the shared `evaluateQualityGate` against the
   policy whose digest is bound into the Ed25519 grant. The guest cannot set
   the policy or `gate.passed`; missing, malformed or incomplete output fails
   closed. Treat all output, generated files, annotations, and artifacts as
   untrusted until validated by the control plane.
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

## Provider evaluation and selected candidate

### Vercel Sandbox — preferred first implementation

Vercel Sandbox is distinct from Vercel Functions. Its documented runtime
creates a dedicated Firecracker microVM with its own guest kernel and
filesystem for each sandbox. Its network firewall is enforced outside the
microVM and supports `deny-all` and explicit allow policies. This satisfies
the architectural isolation target in principle and fits the existing Vercel
account without introducing a second infrastructure vendor.

The adapter must enforce all of the following rather than rely on defaults:

- Create a fresh sandbox for each job with `persistent: false` and an explicit
  `networkPolicy: "deny-all"`; never inherit the platform's `allow-all` default.
- Use a controlled, versioned runner image. Do not rely on a mutable `latest`
  image tag for production execution.
- Checkout the exact authorized SHA in a trusted component outside the guest;
  transfer only a bounded source archive through `writeFiles` or an equivalent
  safe upload API. Do not place GitHub tokens, App credentials, worker HMAC
  secrets, database credentials, or grant tokens in the guest.
- Preinstall approved tools in the runner image. Do not temporarily open
  unrestricted egress to run package-manager scripts from an untrusted PR.
- Apply provider/session timeout and application-side CPU, memory, disk,
  output-size, and wall-clock limits; reject requests that exceed the plan's
  documented limits. Treat logs and files returned by the guest as untrusted.
- Stop the sandbox on every terminal path and reconcile orphaned sandboxes
  after control-plane restarts. Verify `persistent: false` and cleanup behavior
  with provider-level tests before enabling jobs.
- Account for plan-specific limits: Vercel currently documents a 45-minute
  maximum continuous session on Hobby and 24 hours on Pro/Enterprise. Hobby
  concurrency and usage quotas must be checked before rollout.

Vercel Sandbox's own microVM and firewall reduce the need to operate Firecracker
hosts, but they do not replace our trusted checkout, credential separation,
resource policy, audit trail, and cleanup requirements. The default outbound
policy is permissive, so an omitted firewall setting is a security failure.

A Vercel Function or ordinary serverless function is still only a possible
control-plane host; it is not interchangeable with Vercel Sandbox and must
never be treated as the VM boundary.

### Other provider choices not selected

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

The Vercel Sandbox adapter, SDK binding, bounded GitHub exact-SHA resolver,
`createGitHubVercelSandboxProvider` composition helper, structured runner JSON
protocol, host-side diagnostic parser and grant-bound Quality Gate evaluator
are implemented and covered by automated tests. The helper resolves and
validates the exact source before it creates billable compute. Production
execution remains disabled until the
deployed worker composition installs and injects the compatible SDK (v5.2.0
requires Node.js 22.19.0 or later), packages the runner entrypoint at
`/opt/uci/bin/uci-runner` with the engine/modules under `/opt/uci/engine`,
provides reviewed capability handlers and a preinstalled toolchain, connects
authenticated dispatch and lease lifecycle, configures deployment credentials
and resource/network policies, and adds live provisioning, crash
reconciliation, cost controls, and adversarial acceptance evidence.
Merely having a Vercel account or deploying a Vercel Function does not
activate this boundary.


## Runner image build definition (implementation started; validation pending)

A first `runner/Dockerfile` and local-only `build-runner-image.ps1` now define the image layout. The Dockerfile requires a digest-pinned official PowerShell base image, copies only the trusted engine tree and fixed runner entrypoint, makes the engine read-only, and runs as UID/GID 10001. A static contract test guards those properties.

This is not yet a release artifact: no verified base-image digest has been selected, no Docker build has been executed, no image has been pushed, and no registry digest or Vercel Sandbox provisioning/cleanup evidence exists. Do not configure the provider with a local tag or image ID.


### Host-side Quality Gate acceptance status (13/12/2026)

The runner JSON contract and the trusted host parser are implemented. The parser snapshots and validates `dispatch.policy.qualityGate` before the worker begins polling, compares the canonical digest of the full policy object with `grant.policySha256`, validates each bounded envelope/diagnostic and computes the gate decision on the host. The current CI run passed 413 GitHub App tests and the PowerShell smoke test. This closes the earlier missing-parser dependency, but does not prove the VM boundary or a production run. The immutable image still has no selected base digest, local Docker build, registry publication or live sandbox evidence.


### Public artifact redaction

Worker/provider exceptions are not copied verbatim into Quality Gate diagnostics or GitHub Check Run output. The trusted parser publishes only a bounded, syntax-validated error class name and a generic support message; raw exception messages remain in protected host logs because SDK/HTTP errors can contain bearer tokens, signed URLs or response bodies. Regression coverage verifies that a token-bearing error message is absent from the artifact.


### Runner image local smoke

The local build script now runs a disposable offline container smoke after `docker build`: non-root tmpfs workspace, engine initialization, fixed entrypoint invocation and JSON fail-closed assertion. The static CI test verifies that this behavior is present in the script. The Docker build and container smoke themselves remain unexecuted until a Docker host and a selected base-image digest are available.
