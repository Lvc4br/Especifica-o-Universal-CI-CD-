# Execution Authorization & Human Approval Protocol — design v0.1

**Status:** protocol v1 data contracts and the VS Code trusted-host request builder are implemented in draft changes; approval issuance, durable decision audit, authorization evaluation, and isolated execution remain unimplemented.
**Depends on:** validated Workflow Graph 1, Adapter Catalog 1.0, execution policy and canonical workspace identity.
**Security posture:** default deny. The builder creates bounded requests only; it does not approve, authorize, or execute them.

## 1. Purpose and separation of responsibilities

The platform must keep four different questions separate:

1. **Plan:** what exact work is proposed?
2. **Policy assessment:** which declared rules match that proposal?
3. **Approval:** which authenticated people reviewed the exact proposal?
4. **Authorization:** does the trusted control plane permit this exact operation now?

A policy result of `compliant` is not approval. An approval is not an execution capability. A stale approval must never authorize a changed plan.

## 2. Proposed flow

```mermaid
flowchart TD
  A[UPS v1 input] --> B[Validated immutable plan]
  B --> C[Plan digest]
  C --> D[Policy assessment]
  D --> E{Policy outcome}
  E -->|violations| X[Denied]
  E -->|review required or protected target| F[Approval request]
  E -->|no review required| G[Authorization evaluation]
  F --> H[Authenticated human decision]
  H --> I[Append-only audit event]
  I --> G
  G --> J{All authorization checks pass?}
  J -->|No| X
  J -->|Yes| K[Short-lived scoped authorization]
  K --> L[Future isolated executor]
```

The diagram remains the target architecture. Current implementation covers request validation and host-side request construction only; no approval service, grant issuer, authorization control plane, or executor is connected.

## 3. Approval request — required binding

A future approval request should bind to an immutable canonical payload containing at least:

- request ID and schema version;
- repository identity and installation/tenant identity;
- source ref and exact commit SHA;
- pipeline identifier;
- canonical plan digest and plan schema version;
- policy-set digest and assessment digest;
- target environment and requested runner trust class;
- exact job IDs or an explicit whole-plan scope;
- creation time, expiration time and unique nonce;
- required approval count and separation-of-duties constraints.

Canonical serialization and digest algorithm must be versioned. Any change to the plan, commit, policy, environment, runner trust class or requested scope invalidates prior approvals.

## 4. Human decision record

A decision record should contain:

- approval request ID and exact request digest;
- authenticated principal ID from the identity provider (never a caller-supplied display name);
- decision: approve or reject;
- timestamp assigned by the trusted service;
- optional reason/comment with size limits and safe rendering;
- authentication assurance context and source event ID;
- unique decision ID and idempotency key.

The service, not the browser or extension client, establishes actor identity and timestamps. A client must not be able to submit an approval on behalf of another principal.

## 5. Authorization evaluation — default deny

Before issuing any future execution authorization, a trusted control plane must verify:

1. request is well-formed, current and not expired;
2. request digest still matches the exact plan, commit, policy and target;
3. source commit is still eligible under repository policy;
4. policy assessment is valid and has no blocking findings;
5. every required approval is present, authentic, unique and not revoked;
6. approvers satisfy role, membership, separation-of-duties and quorum rules;
7. no approver is prohibited from self-approving the change;
8. request nonce and approval decisions have not been consumed or replayed;
9. target environment and runner trust class match the approved scope;
10. no revocation, incident hold or policy-version change invalidates the request.

Failure, missing data, unavailable identity provider or ambiguous state means deny, never allow.

## 6. Expiration, revocation and replay

- Approval requests and authorization grants must have short, policy-defined lifetimes.
- Expiration is checked server-side at decision time and immediately before dispatch.
- Revocation must invalidate outstanding grants and pending requests.
- A unique nonce and idempotency key prevent duplicate processing; replayed events are recorded but not re-applied.
- A consumed approval cannot be reused for another run.
- Any change in commit SHA, plan digest, policy digest, environment or job scope requires a new request.
- Clock skew, delayed webhook delivery and out-of-order events require explicit handling.

## 7. Audit model

Use append-only events, not mutable status fields as the only record. Minimum event families:

- request created, updated, expired, cancelled;
- approval granted, rejected, revoked;
- policy assessment attached or superseded;
- authorization denied, issued, expired, revoked, consumed;
- execution dispatch requested, started, completed or failed (future only).

Each event should include a stable event ID, sequence or ordering metadata, server timestamp, actor/service identity, correlation ID, request digest and previous-event linkage or equivalent tamper-evidence. Audit storage must be access-controlled, retained according to a documented policy, and independently exportable. A hash chain alone is not proof against a privileged attacker who can rewrite the entire store; stronger anchoring and access separation are required.

## 8. Trust boundaries and threats

| Threat | Required control |
|---|---|
| Client forges approver identity | Server-side identity-provider verification |
| Approval replay | Nonce, idempotency, single-use consumption |
| Plan changes after approval | Canonical digest binding and reapproval |
| Self-approval / collusion | Separation-of-duties and quorum policy |
| Stale or delayed webhook | Event timestamp, dedupe, state revalidation |
| Revoked membership | Recheck authorization at decision and dispatch |
| Audit tampering | Append-only storage, separated privileges, integrity verification |
| Confused-deputy execution | Scope-bound short-lived grant; executor validates audience and target |
| TOCTOU between approval and dispatch | Revalidate immutable inputs immediately before dispatch |
| Identity provider unavailable | Fail closed |

## 9. Non-goals of this design

This proposal does not:
- establish an authenticated enterprise principal beyond the explicit local VS Code user action;
- store credentials, secrets or signing keys;
- implement enterprise/remote approval APIs, SSO/OIDC or federated principal identity;
- issue execution tokens;
- authorize or launch commands;
- provision or contact runners;
- claim regulatory compliance or tamper-proof audit.

## 10. Implementation gates

Before any grant can authorize actual execution:
- threat model and abuse cases reviewed;
- cross-language canonical serialization test vectors and compatibility review;
- identity provider and tenant boundary selected;
- role, quorum and separation-of-duties semantics approved;
- transactional state machine and concurrency behavior tested;
- revocation, replay, expiry and TOCTOU adversarial tests pass;
- audit retention, export and tamper-evidence design reviewed;
- isolated runner and credential boundary independently reviewed.

Until all gates are met, the protocol's isolated executor and final authorization path remain disabled. The existing legacy PowerShell `run` commands are a separate path, are not covered by this protocol, and are not a sandbox; they require a separate risk review and must not be described as isolated execution.

## 11. Implementation status — protocol v1

The following boundaries are implemented in the current draft work:

- `shared/contracts/src/execution-authorization.ts` validates Execution Request, Execution Policy, Approval Grant and Execution Receipt data.
- `integrations/vscode/src/executionRequestBuilder.ts` builds requests in the trusted VS Code host from a validated Workflow Graph and exact Adapter Catalog matches.
- The builder hashes the original graph and catalog bytes, binds the canonical workspace URI, resolves working directories with `realpath`, rejects paths outside the workspace, and uses only catalog-owned executable identifiers and arguments.
- The builder requires a default-deny policy, an allowlisted adapter, `tool-execution` action and mandatory trusted-host approval. It rejects network, secret and workspace-write permissions and does not copy environment values.
- If any step fails validation, the builder returns no requests.
- `integrations/vscode/src/executionApproval.ts` can issue a short-lived, single-use local grant only after an injected trusted-host confirmation callback explicitly approves; its in-memory vault consumes the grant once and binds it to the exact request digest, workspace, adapter, action and policy revision.
- `shared/contracts/src/execution-authorization.ts` includes `evaluateExecutionAuthorization`, a pure fail-closed evaluator that rechecks current workspace identity/content snapshot/source/catalog digests, policy revision, adapter/action allowlists, environment keys, limits, grant binding, expiry and request freshness. The VS Code in-memory vault calls this evaluator when consuming a grant, so consumption requires current policy and source state. It does not dispatch a process.
- `integrations/vscode/src/executionApprovalCommand.ts` exposes a modal, per-step approval flow. It reads the allowlist only from user-level machine settings; the default allowlist is empty.
- `integrations/vscode/src/executionAuditStore.ts` records request-prepared and approval-granted/denied events in a local JSONL SHA-256 hash chain. It stores digests and identifiers only, fails closed on corruption/capacity, and does not claim tamper-proof or remote audit.

The following are explicitly **not implemented** and must remain disabled until separately reviewed:

- Authenticated principal identity/SSO, enterprise roles, quorum and separation-of-duties. The current VS Code modal is an explicit local user action, not federated identity. Requests bind a deterministic workspace snapshot digest (regular files, bounded to 20,000 files/256 MB; known secret/generated paths excluded; symlinks rejected). The future executor must recompute this digest while creating an immutable copy before dispatch.
- Durable Approval Grant persistence, revocation and cross-process replay protection. The current in-memory vault is process-local and is cleared on restart.
- Immutable workspace copy at dispatch, remote/signed audit, retention/export/rotation, execution lifecycle events and multi-process tamper resistance. The current local hash-chain log covers request preparation and approval outcomes only.
- Revalidation of source commit, workspace, catalog and policy immediately before execution.
- Isolated local or remote runner, resource/network/filesystem sandboxing, secret brokering and artifact handling.
- Any automatic Check Run publication or webhook-triggered execution.

The `adapter.version` in the current request builder is the Adapter Catalog schema version (`1.0`); the exact catalog SHA-256 digest additionally binds the selected adapter definition. A future catalog revision should add explicit per-adapter versioning before independent adapter releases are supported.