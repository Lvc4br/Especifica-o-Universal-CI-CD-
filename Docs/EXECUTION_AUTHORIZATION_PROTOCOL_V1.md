# Execution Authorization Protocol v1

Status: **Proposed contract — design phase**. This document defines the trust boundary required before any native Workflow Graph job can be executed. It does not implement a runner, grant permission to execute, or certify the engine as a sandbox.

## 1. Purpose

Universal Workflow Graph 1 describes work. It is not an execution capability.

The protocol separates four concerns:

1. **Request** — an untrusted, immutable proposal derived from a validated graph and a selected catalog adapter.
2. **Policy** — host-owned rules that decide whether the requested action is eligible for approval.
3. **Grant** — a short-lived, one-use capability created only by the trusted host after a contextual user approval.
4. **Receipt** — an auditable result describing what the host attempted and what happened.

No field supplied by a workspace document, extension webview, task script, adapter metadata, or remote provider may mint or broaden a grant.

## 2. Security invariants

- Default deny: missing, malformed, stale, ambiguous, or unverifiable authorization blocks execution.
- A boolean such as `executionEnabled`, `approved`, `trusted`, or `allowRun` inside a graph or plan is never authorization.
- `run.executable` and `run.args` are untrusted data. They are never passed directly to a process launcher.
- Every executable invocation resolves to exactly one enabled adapter ID and immutable adapter version from the trusted catalog.
- The host recomputes the canonical request digest immediately before execution and compares it with the approved digest.
- Approval is bound to one workspace identity, one adapter/version, one argument vector, one working directory, one action class, one policy revision, and one expiry.
- Grants are one-use, short-lived, non-transferable, and consumed atomically before process creation.
- No shell is used. The process is started with an executable path and a structured argument vector.
- Workspace paths are resolved physically; symlinks, junctions, and traversal outside the workspace are rejected unless a future explicit policy supports a separately approved external root.
- Environment variables are deny-by-default and constructed from a minimal host-owned allowlist. The ambient user environment is not inherited wholesale.
- Output, duration, process count, and resource usage are bounded. Cancellation is propagated and the process tree is terminated best-effort.
- Logs and receipts must redact secrets. Raw secret values, tokens, credentials, and unredacted sensitive output must never be persisted as receipt fields.
- Approval is not a sandbox. Project scripts and tools can still access resources available to the operating-system account unless stronger isolation is provided.

## 3. Protocol data model

The following TypeScript-shaped declarations are normative design intent. Runtime schemas and validators must be added before implementation.

### 3.1 ExecutionRequest

```ts
type ExecutionAction =
  | "read-only"
  | "tool-execution"
  | "workspace-write"
  | "network-access"
  | "secret-access"
  | "publish"
  | "deploy";

interface ExecutionRequest {
  protocolVersion: "1";
  requestId: string;
  createdAt: string;
  workspace: {
    canonicalUri: string;
    identityDigest: string;
  };
  source: {
    format: "universal-workflow-graph";
    version: "1";
    documentDigest: string;
    jobId: string;
    stepId: string;
  };
  adapter: {
    id: string;
    version: string;
    catalogDigest: string;
  };
  invocation: {
    executableId: string;
    args: string[];
    workingDirectory: string;
    environmentKeys: string[];
  };
  action: ExecutionAction[];
  limits: {
    timeoutMs: number;
    maxStdoutBytes: number;
    maxStderrBytes: number;
    maxProcesses: number;
  };
  policyRevision: string;
}
```

The request contains environment key names only, never secret values. Adapter resolution must happen before this request is displayed. The request is immutable after preview; any change creates a new request and invalidates prior approval.

### 3.2 ExecutionPolicy

```ts
interface ExecutionPolicy {
  protocolVersion: "1";
  revision: string;
  defaultEffect: "deny";
  allowedAdapterIds: string[];
  allowedActions: ExecutionAction[];
  maxTimeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  maxProcesses: number;
  allowNetwork: false;
  allowSecrets: false;
  allowWorkspaceWrites: false;
  allowedEnvironmentKeys: string[];
  requireApprovalFor: ExecutionAction[];
}
```

Policy is owned by the trusted extension host or administrator. Workspace configuration may request stricter behavior but cannot loosen host policy. A policy revision change invalidates pending grants. The initial local protocol profile denies network, secrets, publish, deploy, and workspace writes. Tool execution is still an explicit side effect and requires approval.

### 3.3 ApprovalGrant

```ts
interface ApprovalGrant {
  grantId: string;
  protocolVersion: "1";
  requestDigest: string;
  workspaceIdentityDigest: string;
  adapterId: string;
  adapterVersion: string;
  action: ExecutionAction[];
  policyRevision: string;
  approvedAt: string;
  expiresAt: string;
  usage: "single";
  issuer: "trusted-host";
}
```

A grant is created in host memory, not accepted from a workspace file or webview message. It is not a bearer token exposed to extensions or project code. The host stores and consumes it internally. Persisted grants are forbidden in v1.

### 3.4 ExecutionReceipt

```ts
interface ExecutionReceipt {
  receiptVersion: "1";
  receiptId: string;
  requestDigest: string;
  workspaceIdentityDigest: string;
  adapterId: string;
  adapterVersion: string;
  policyRevision: string;
  grantId: string;
  startedAt: string;
  completedAt: string;
  outcome: "succeeded" | "failed" | "timed-out" | "cancelled" | "blocked";
  exitCode?: number;
  stdout: { bytes: number; redactedPreview?: string; truncated: boolean };
  stderr: { bytes: number; redactedPreview?: string; truncated: boolean };
  warnings: string[];
  host: { platform: string; appVersion: string };
}
```

Receipts describe observed execution and limitations. They do not assert that a project is safe, compliant, vulnerability-free, or production-ready. Output previews must be sanitized and bounded; full raw output is stored only under a separate retention policy and must never include known secret values.

## 4. Action classes and approval

| Action | v1 default | Approval behavior |
|---|---|---|
| Read-only workspace inspection | Allow within fixed limits | No execution grant; must remain non-executing |
| Tool execution (lint/test/build/security scanner) | Deny until requested | Show adapter, command preview, cwd, environment keys, network assumptions, expected writes and limits; require explicit approval |
| Workspace write | Deny | Not supported by initial v1 runner |
| Network access | Deny | Not supported by initial v1 runner |
| Secret access | Deny | Not supported by initial v1 runner |
| Publish / deploy | Deny | Not supported by initial v1 runner |

The approval screen must use plain language and expose the effective command, not merely a job label. It must show when a tool can execute project-defined scripts (for example package manager lifecycle hooks), may access the network, or may write files. If these effects cannot be reliably determined, show them as unknown and block or require a stronger confirmation policy; do not imply that a tool is harmless because its adapter is allowlisted.

## 5. Request construction and canonical digest

The trusted host constructs requests from:
- a validated Workflow Graph 1 document;
- the trusted adapter catalog and a unique adapter resolution;
- current workspace identity and physical path resolution;
- host policy and effective limits.

Canonical serialization must be deterministic: UTF-8, stable object key ordering, normalized path representation for the current platform, exact argument array order, and explicit inclusion of all security-relevant fields. Hash with SHA-256. The digest must include the adapter catalog digest, adapter version, executable identity, arguments, cwd, environment key names, action classes, limits, workspace identity, source document digest, and policy revision.

Do not normalize away meaningful argument differences. Do not hash a shell-joined command string. The exact structured vector is the approved object.

## 6. Approval lifecycle

1. Validate the graph and identify the selected job/step.
2. Resolve the step to exactly one trusted adapter. Unknown or ambiguous resolution blocks.
3. Construct and freeze the request; validate workspace path, cwd, arguments, environment keys and limits.
4. Evaluate host policy. Any deny finding blocks before prompting.
5. Present a contextual preview and wait for an explicit user action.
6. On approval, create a host-internal one-use grant bound to the canonical request digest and current policy revision.
7. Immediately before process creation, revalidate workspace identity, cwd, adapter catalog version, policy revision, expiry, request digest and grant state.
8. Atomically consume the grant. Replays and concurrent duplicate attempts fail closed.
9. Launch only the resolved adapter executable with a structured argument vector and `shell: false`.
10. Enforce timeout, output caps, cancellation and process limits; collect a sanitized receipt.
11. Destroy the grant and ephemeral secret material, if a later protocol version ever permits secrets.

Any mutation to graph content, args, cwd, adapter, workspace, environment keys, policy, limits or catalog invalidates approval and requires a new preview.

## 7. Local process runner requirements

The initial runner is local-first and offline. It must:
- accept only an internal resolved-adapter object, never a raw graph step;
- use an absolute executable resolved from a trusted toolchain discovery result or adapter provider;
- pass arguments as an array; never invoke `cmd.exe /c`, `powershell -Command`, `sh -c`, or equivalent wrappers;
- set `shell: false` explicitly;
- use a minimal explicit environment and remove sensitive ambient variables;
- set cwd only after physical path validation under the canonical workspace root;
- cap stdout and stderr independently and continue draining streams safely after truncation;
- enforce a wall-clock timeout and terminate the child process tree best-effort on timeout/cancel;
- guard against duplicate invocation and race conditions;
- classify missing tools as unavailable, not as permission to download or install them silently;
- never execute package scripts or project hooks during first-run analysis;
- record structured outcomes without persisting secrets.

An allowlisted adapter is a routing decision, not proof that the underlying tool is safe. For example, package managers may execute lifecycle scripts and build tools may run arbitrary project code. The approval UX must disclose this.

## 8. Workspace and path identity

The host must canonicalize the workspace root and requested cwd using filesystem-aware resolution. String-prefix checks are insufficient. Reject:
- path traversal;
- symlink or junction escapes;
- paths resolving outside the workspace;
- non-existent or non-directory cwd;
- ambiguous workspace roots;
- workspace identity changes between approval and launch.

The workspace identity digest should combine the canonical root URI with stable host-observed identity material. Do not include secrets or upload path information to external services. Cross-platform path rules must be tested independently on Windows, macOS and Linux.

## 9. Adapter catalog trust

The adapter catalog is versioned metadata, not a security boundary by itself. The host must:
- validate catalog schema and digest;
- resolve exactly one adapter and one applicable variant;
- pin the adapter version and executable identity into the request;
- reject duplicate IDs, duplicate/ambiguous variants, unknown tools and unexpected argument templates;
- treat catalog changes as policy-relevant and invalidate pending grants;
- keep user-defined adapters disabled by default until explicitly trusted through a separate trust flow.

A catalog entry must not permit free-form executable interpolation. Arguments are generated from trusted adapter templates plus narrowly typed, validated parameters. If a provider cannot meet this contract, it cannot run through the v1 runner.

## 10. Receipts, history and retention

Receipts are append-only evidence records. They should be suitable for local project history and later Project Passport integration. Store:
- request and document digests;
- adapter identity/version and catalog digest;
- policy revision and grant reference;
- start/end timestamps and outcome;
- exit code, bounded output metadata, warnings and host version.

Do not store grant secrets, environment values, access tokens, credentials, full environment dumps, or raw unsanitized output. The user must be able to clear local history according to a documented retention policy. Exporting or synchronizing receipts requires a separate explicit action and data disclosure.

## 11. Threat model and non-goals

Threats considered:
- malicious or compromised workspace content;
- forged `approved` flags in graph JSON;
- modified request after approval;
- replayed or expired grants;
- adapter ID collision or catalog tampering;
- path traversal and symlink/junction escape;
- shell injection through executable, args, cwd or environment;
- ambient environment and secret leakage;
- unbounded output, hangs, process spawning and cancellation races;
- unsafe project hooks hidden behind package managers/build tools;
- stale policy or catalog during approval.

Non-goals for v1:
- OS-level sandboxing or container isolation;
- guaranteeing that arbitrary project code cannot access user files or network;
- secret brokerage;
- remote/cloud execution;
- publish/deploy;
- workspace mutation;
- automatic tool installation;
- cryptographic signing of receipts;
- compliance or security certification.

## 12. Required conformance tests

Before runner implementation can be considered ready, tests must cover:
- no grant, malformed grant, expired grant, replay, concurrent replay;
- request tampering after approval;
- policy revision change and catalog digest change;
- unknown, disabled, duplicate or ambiguous adapter;
- raw executable in graph never reaching process launcher;
- shell metacharacters preserved as inert argument data;
- cwd traversal, symlink escape and Windows junction escape;
- workspace identity change between approval and execution;
- environment allowlist and ambient secret non-inheritance;
- stdout/stderr caps, truncation, timeout, cancellation and process-tree termination;
- output redaction and receipt schema validation;
- missing tool behavior without silent download/install;
- no script execution during first-run analysis;
- platform-specific behavior on Windows, macOS and Linux.

Security tests must assert that blocked requests never invoke the process launcher.

## 13. Delivery sequence

1. Add runtime schemas and pure validators for request, policy, grant and receipt.
2. Add deterministic canonicalization and digest tests.
3. Add a host-owned approval/grant service with one-use semantics, without process execution.
4. Add a local runner accepting only validated internal requests and grants.
5. Add an adapter resolver backed by the canonical catalog; never pass Workflow Graph executables through directly.
6. Add VS Code preview/approval UX and receipt history.
7. Add a separately reviewed PowerShell provider bridge, preserving UPS Adapter Pipeline 1.0 semantics.
8. Consider workspace writes, network, secrets, publish and deploy only as separate protocol capabilities with dedicated policy and UX reviews.

Each stage should be a separate reviewable commit with tests. No stage authorizes merging or publishing by itself.

## 14. Compatibility

- Universal Workflow Graph 1 remains a declarative planning format.
- UPS Adapter Pipeline 1.0 remains the PowerShell engine format.
- Existing PowerShell execution behavior is not silently changed by this protocol.
- The v1 protocol is additive and local-first.
- No license, package ownership, commercial boundary or cloud architecture changes are implied.

## 15. Implementation status (2026-11-29)

The first contract-only implementation slice is now present in `shared/contracts`:

- TypeScript interfaces for `ExecutionRequest`, `ExecutionPolicy`, `ApprovalGrant`, and `ExecutionReceipt`.
- Runtime validators exported from the shared contracts package.
- Four JSON Schemas: `execution-request.schema.json`, `execution-policy.schema.json`, `approval-grant.schema.json`, and `execution-receipt.schema.json`.
- Bounded fields, strict unknown-field rejection, SHA-256 digest shape checks, identifier validation, timestamp checks, unique action lists, and bounded process/output limits.
- Protocol v1 policy validation rejects network, secret, workspace-write, publish and deploy permissions. Only read-only and explicitly approved tool execution can be enabled by the initial policy profile.
- Environment fields carry key names only; values are not part of the request or policy contract.
- Tests cover valid documents, malformed roots, raw executable/path injection attempts, environment-value injection, invalid digests, excessive limits, default-deny policy, elevated action rejection, untrusted/reusable/expired grants, and malformed receipts.

This slice is contract validation only. It does not compute cryptographic request digests, issue or consume grants, evaluate a live policy, validate filesystem paths, launch processes, redact real process output, or create VS Code approval UI. Those are separate follow-up slices and remain unavailable until implemented and tested.

## 16. Host digest and grant-store implementation slice (2026-11-29)

The VS Code Extension Host now contains an initial implementation of the second delivery stage:

- Deterministic canonical JSON serialization for JSON primitives, dense arrays and plain data objects. Object keys are sorted; array order and exact argument strings are preserved.
- Canonicalization rejects cycles, sparse arrays, accessors, symbol keys, custom array properties, non-enumerable data properties, non-finite numbers and non-JSON objects.
- SHA-256 request digest generation validates the complete `ExecutionRequest` first. The digest covers the complete request object, including workspace identity, Workflow Graph source digest and references, adapter/version/catalog digest, executable ID, structured arguments, working directory, environment key names, action classes, limits and policy revision.
- An in-memory grant store issues short-lived (maximum five-minute), single-use grants when its caller supplies an approval-confirmation object bound to the exact request digest. **This object is currently a caller assertion, not an unforgeable proof of user intent or a security boundary.** It must not be treated as production authorization until issuance is encapsulated behind a host-owned VS Code command that itself displays and verifies the approval UI; no webview message, workspace document, task, or external command may call the issuer directly.
- Grant consumption is synchronous and deletes the grant before returning it to the caller. Expired, replayed, malformed, or mismatched requests fail closed; a failed consume attempt burns the pending grant.
- Tests cover canonical key ordering, argument ordering, digest sensitivity, malformed canonical values, explicit approval, tampering, workspace/adapter/policy/action changes, expiry, replay, elevated-action rejection and revocation.



The current VS Code extension activation module does not yet import or invoke `executionAuthorization.ts`, and `package.json` exposes no approval command. The grant-store tests validate its local mechanics only; they do not validate a real UI approval flow. The next implementation stage must add the host-owned approval command and explicit policy evaluation before any grant is consumable by an execution path.

This is an authorization primitive, not a complete execution path. It does not yet display the approval UI, independently evaluate the effective host policy, resolve and pin an adapter at runtime, validate physical paths or symlink/junction boundaries, launch a process, enforce process/output limits, redact real process output, or create receipts. No new runner is enabled by this slice, and existing execution commands must not be treated as using this grant store. The implementation must pass local build and test validation before it is considered verified.


## Trusted request builder implementation boundary

`shared/contracts/src/trusted-execution-request-builder.ts` builds request documents only after the Workflow Graph and Adapter Catalog pass the existing strict converter validation. Each step must exactly match one catalog command. Execution identity comes from the catalog adapter ID/version and explicit action classification; the workflow's executable string is never copied into `executableId`. The catalog must include `version` and `actions` metadata for every adapter that will be executed. The policy is validated with default-deny semantics and must explicitly allow the adapter and every declared action. Environment values are rejected and never copied. A host-owned resolver must confirm that every resolved working directory remains inside the canonical workspace. The host supplies SHA-256 digests for the original workflow document, adapter catalog and workspace identity, plus unique request IDs. Requests are bounded by policy limits. The builder does not issue approval grants, execute processes, access secrets, enable network access, or authorize deployments; approval and isolated execution remain separate host responsibilities.


`ExecutionPolicy.requireApprovalFor` may be an empty array when no action class is policy-mandated to prompt. The VS Code broker remains stricter for protocol v1: `tool-execution` always requires an explicit one-time confirmation, even if that list is empty. This prevents an accidental policy omission from silently authorizing process execution.


Execution requests are emitted in the deterministic topological order produced by the validated Workflow Graph conversion. Job dependencies and intra-job step order are preserved; consumers must not reorder the returned request array when running a workflow sequentially.


## VS Code local Docker command

The VS Code command `universalCicd.executeWorkflowInSandbox` is contributed but disabled by default. Its enable flag, runtime image digest, and adapter ID/version/entrypoint registry are application-scoped user settings, not workspace settings. It accepts only a local `file://` workspace and a regular Workflow Graph file inside that workspace; symlinked workflow/catalog files are rejected. The command loads the extension-packaged canonical adapter catalog, hashes the graph/catalog/workspace identity, builds a default-deny policy, and includes the runtime image and adapter registry in the policy revision. It asks for a separate one-time modal approval before every `tool-execution` step, runs sequentially in topological order, and stops on denial or non-success. No image is downloaded, no Docker command is started before approval, and no webhook/PR event activates this command. The Docker image remains administrator/user supplied and must be independently reviewed and pinned by digest.
