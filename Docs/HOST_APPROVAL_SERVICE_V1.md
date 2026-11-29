# Host-Owned Approval Service v1

Status: design specification; not an execution implementation.

Date: 2026-11-29

## 1. Purpose

Define the only supported path for turning a validated execution request into a short-lived, one-use approval grant inside the VS Code Extension Host.

This service is a consent boundary. It is not a sandbox, does not make project code safe, and must not launch a process in this milestone.

## 2. Security boundary

The Extension Host is the sole owner of:
- request construction and immutable request snapshots;
- effective host policy evaluation;
- approval preview and the user's modal decision;
- grant issuance, storage, revocation and consumption;
- the mapping between an approved preview and its exact request digest.

Untrusted inputs include workspace files, Workflow Graph documents, webview messages, task definitions, terminal text, adapter metadata not yet validated by the host, and commands invoked by other extensions.

None of those inputs may call the grant issuer, provide an ExplicitApprovalConfirmation, choose an arbitrary request to approve, or supply a grant ID to an execution path.

The existing HostApprovalGrantStore.issueAfterExplicitApproval caller-assertion API must remain an internal primitive. It must not be exposed as a command, webview message, URI handler, task, setting, or public extension API.

## 3. Scope of this milestone

In scope:
- a host-owned approval service with a narrow internal API;
- host policy evaluation before showing any approval dialog;
- a contextual, modal approval preview;
- grant issuance only after the exact affirmative modal choice;
- binding the grant to the immutable request digest and current workspace/policy context;
- cancellation, denial, stale-request rejection and revocation;
- unit tests with an injected VS Code UI/policy boundary.

Explicitly out of scope:
- process creation or execution;
- adapter discovery or downloading/installing tools;
- workspace writes;
- network, secrets, publish or deploy;
- webview-based approval;
- persistence or export of grants;
- claims of sandboxing or OS isolation.

## 4. Required internal API

The public-to-extension surface should expose only an operation equivalent to:

    interface HostApprovalService {
      requestApproval(candidate: HostConstructedCandidate): Promise<ApprovalDecision>;
      revokePending(): void;
    }

The concrete types must be module-private or otherwise inaccessible to workspace/webview callers. Do not export the grant store or its issuance method from the extension package.

HostConstructedCandidate must be produced by trusted host code after validating the graph, resolving the adapter, resolving the workspace and constructing the complete ExecutionRequest. It must not be deserialized directly from a webview or workspace file.

ApprovalDecision should be a discriminated result such as approved/denied/blocked/cancelled. It must not return the bearer-like grant object to a webview or external caller. Prefer returning an opaque host-owned handle only if a later, separately reviewed executor requires it; the grant itself remains in the service's private store.

## 5. Approval sequence

1. Receive a candidate created by trusted Extension Host code.
2. Validate the complete request with the shared runtime validator.
3. Recompute its canonical SHA-256 digest inside the host.
4. Evaluate the effective host-owned policy. Missing, malformed, stale, unknown or elevated permissions block before any UI prompt.
5. Verify the request still refers to the active workspace and a uniquely resolved, enabled adapter.
6. Build a preview from validated fields, not from arbitrary display strings supplied separately by a caller.
7. Show a modal VS Code confirmation with explicit Approve and Deny choices. Closing the dialog, Escape, window shutdown or any unexpected result is denial.
8. On Deny/cancel, issue no grant.
9. On Approve, recheck workspace identity and policy revision. If either changed while the dialog was open, block and require a fresh request.
10. Issue a one-use grant bound to the exact digest and context. Keep the grant private to the service.
11. Return only the decision status to the trusted caller. Do not execute anything in this milestone.

No approval dialog may be shown for an invalid or policy-denied request.

## 6. Preview requirements

The modal preview must be human-readable and include:
- adapter display name, immutable ID and version;
- exact executable identity and structured arguments, rendered without shell joining;
- working directory relative to the active workspace where possible;
- action classes and effective policy revision;
- environment variable names only (never values);
- timeout, stdout/stderr caps and process limit;
- known side effects, including file writes and network assumptions;
- explicit warning when a package manager/build tool can run project-defined lifecycle hooks or arbitrary project code;
- an "unknown effects" warning when the host cannot determine effects reliably.

Do not describe an allowlisted tool as safe. If the effects are unknown or the adapter cannot provide a reliable preview, block rather than showing a misleading approval prompt.

The preview must escape/control-character-sanitize all untrusted display values and enforce strict length limits. Do not place raw untrusted values into Markdown/HTML or command strings.

## 7. Policy profile for this milestone

Default deny. This milestone may support approval requests only for the v1 tool-execution action where all required policy checks pass. The existing v1 restrictions remain absolute:
- network access: denied;
- secret access: denied;
- workspace writes: denied;
- publish: denied;
- deploy: denied.

Read-only inspection remains separate and does not require an execution grant. A UI approval cannot override a policy denial.

## 8. Race and invalidation handling

The service must deny if any of the following changes before grant issuance:
- active workspace identity;
- canonical request digest;
- adapter ID, version or catalog digest;
- effective policy revision;
- request expiry or validity window.

Pending grants must be revocable on workspace-folder changes, extension deactivation, policy changes and explicit user cancellation. Grants are in-memory only and must be cleared on deactivation.

The grant store's current synchronous one-use consumption semantics must be preserved and covered by tests. Failed or mismatched consumption must burn the grant.

## 9. Test requirements

Use dependency injection for the modal UI and policy provider so tests do not require an interactive VS Code window.

Required tests:
- invalid request: blocked and UI is never called;
- policy denial/elevated action: blocked and UI is never called;
- explicit Deny: no grant issued;
- modal dismissal/undefined result: no grant issued;
- explicit Approve: exactly one grant bound to the displayed request digest;
- request mutation while prompt is open: no grant issued;
- workspace identity change while prompt is open: no grant issued;
- policy revision change while prompt is open: no grant issued;
- adapter/catalog change while prompt is open: no grant issued;
- untrusted descriptive strings are sanitized and bounded;
- argument vectors and working directories are shown losslessly, including whitespace/control characters;
- oversized exact invocation previews block before the modal;
- environment values never appear in preview;
- workspace/webview/task inputs cannot invoke the issuer;
- deactivation/revocation clears pending grants;
- no process launcher is imported or called by this service.

A test must assert that every blocked/denied/cancelled path creates zero grants.

## 10. Integration constraints

- Do not add an externally invokable approveExecution command.
- Do not add a webview message that can request or confirm approval.
- Do not accept a caller-supplied confirmed: true object at the service boundary.
- Do not reuse the legacy PowerShell execute(command, true) path as proof of protocol authorization.
- Do not connect this service to a process runner in this milestone.
- Keep the grant store module-private and do not expose raw grants in logs, output channels, telemetry or receipts.
- Keep existing execution behavior unchanged; no existing command gains new capabilities from this work.

## 11. Exit criteria

This design milestone is complete only when:
- the host service is implemented behind a private module boundary;
- all tests in Section 9 pass;
- the extension and contracts build;
- a code review confirms there is no external grant-issuance surface;
- documentation clearly states that approval is consent, not sandboxing;
- no process execution has been connected or enabled.

A passing test suite for the grant store alone does not satisfy these criteria.


## 12. Initial implementation status

The first internal implementation is in `integrations/vscode/src/hostApprovalService.ts`.

Implemented in this slice:
- dependency-injected policy, host-context and modal boundaries;
- request validation and immutable canonical snapshot before preview;
- default-deny policy validation, adapter/action/limit/environment checks;
- v1 elevated-action rejection and unknown-effects rejection before UI;
- bounded, control-character-sanitized preview fields;
- environment variable names only; values are not part of the request contract;
- modal approval is followed by a fresh policy and workspace/adapter/catalog context check;
- grant issuance remains inside the service and only the decision status is returned;
- pending grants can be revoked through the service;
- no process runner is imported or called.

This is an internal service primitive, not yet wired to extension activation or any user-facing command. No production request-construction path currently supplies a HostConstructedCandidate. The injected modal is not yet the VS Code UI implementation. These omissions are intentional until the host-owned candidate construction and real VS Code modal are reviewed together.

The test file `integrations/vscode/test/host-approval-service.test.cjs` covers core fail-closed and race behavior. The full local build and test suite must be run after pulling these commits; passing the existing grant-store tests alone is not sufficient.


## 13. Preview fidelity hardening (2026-11-29)

The approval preview now renders every argument and the working directory as JSON string literals. This preserves the exact value, including meaningful whitespace and escaped control characters, instead of silently truncating or replacing execution-critical text. The combined exact invocation preview is capped at 32 KiB; requests exceeding that display budget are blocked before the modal. Descriptive metadata remains sanitized and bounded separately.

This prevents a user from approving a shortened or visually altered command representation while the host retains a different argument vector.
