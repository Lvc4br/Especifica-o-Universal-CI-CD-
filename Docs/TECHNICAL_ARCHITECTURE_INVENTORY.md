# Technical Architecture Inventory — v1

> Status: evidence-based inventory of the current repository and the in-progress VS Code branch.
> Scope: architecture, package boundaries, duplicate responsibilities, execution model, and the next safe implementation sequence.
> This document is an inventory and proposal. It does not certify security, declare feature completeness, change licensing, or authorize a merge.

## 1. Executive finding

Universal CI/CD currently has two parallel product paths:

1. **Legacy/local engine (PowerShell):** the repository-root `cicd.ps1` entry point loads PowerShell modules for configuration, detection, planning, adapter resolution, process execution, reports, workspaces, and UPS inspection/execution.
2. **Native VS Code experience (TypeScript):** `integrations/vscode` contains a VS Code extension with workspace analysis, a declarative native planner, a guided dashboard, and an optional child-process bridge to the PowerShell engine.

The direction is viable, but the two paths are not yet one coherent execution architecture. The native planner is read-only and its plan model is distinct from the UPS execution contract. The PowerShell engine owns allowlisted execution. The extension can therefore present a native plan without currently converting that plan into a validated, reviewable, executable pipeline.

**Recommended direction:** keep the VS Code extension useful without PowerShell; make TypeScript/JSON contracts the explicit integration boundary; retain the PowerShell engine as an optional provider during migration; and converge detection, planning, capability reporting, approval, execution, and evidence on versioned contracts. Do not make both implementations silently authoritative for the same behavior.

## 2. Evidence inspected

The following files were inspected on branch `feat/vscode-guided-dashboard-implementation`, unless otherwise stated:

| Area | Files | What the evidence shows |
|---|---|---|
| Extension package | `integrations/vscode/package.json`, `integrations/vscode/tsconfig.json` | VS Code extension package, Activity Bar/Explorer views, command contributions, compiled entry point, TypeScript build configuration |
| Native analysis | `integrations/vscode/src/workspaceAnalysis.ts`, `integrations/vscode/src/nativePlanningCommand.ts` | Read-only workspace discovery, manifest evidence, technology definitions, file limits, path checks |
| Native planning | `integrations/vscode/src/nativePlan.ts` | Separate declarative plan schema; steps are review-required, execution disabled, approval required |
| Dashboard | `integrations/vscode/src/webviewDashboard.ts` | Local webview, nonce-based CSP support, command allowlist, state messages, onboarding persistence |
| Engine bridge | `integrations/vscode/src/engineClient.ts`, `integrations/vscode/src/extension.ts` | PowerShell child-process integration, structured argument vector, no shell interpolation, bounded output and cancellation/timeout handling |
| Shared contracts | `shared/contracts/package.json`, `shared/contracts/src/index.ts` | Common TypeScript package for pipeline results, integration health, Workflow Graph validation/planning, capability resolution, pipeline intelligence and policy evaluation |
| GitHub integration | `integrations/github-app/package.json` | Separate Probot-based GitHub App package |
| Legacy engine | `cicd.ps1`, `Modules/Detector/Detector.ps1`, `Modules/Engine/Plan.ps1`, `Modules/Adapters/Registry.ps1`, `Core/Process.ps1`, `Modules/Engine/Ups.ps1` | PowerShell entry point, recursive detection/planning, allowlisted adapter map, process execution and read-only UPS inspection |
| Pipeline contract | `Schemas/ups.schema.json` | UPS Adapter Pipeline 1.0 JSON Schema with a fixed adapter enum |
| Project build | root `package.json` | npm workspaces for contracts, VS Code, and GitHub App; development toolchain requires Node.js >=20 |

The root `LICENSE` and extension package both declare MIT on the inspected branch. This inventory does not constitute a complete copyright, dependency-license, or contributor-rights audit.

## 3. Current architecture map

```text
Universal CI/CD repository
|
+-- integrations/vscode/                  VS Code product surface
|   +-- workspaceAnalysis.ts              Native read-only detection
|   +-- nativePlan.ts                     Native declarative plan model
|   +-- nativePlanningCommand.ts           Native planning workflow
|   +-- webviewDashboard.ts                Guided dashboard and local UI
|   +-- engineClient.ts                    Optional PowerShell process bridge
|   +-- extension.ts                       Commands, providers and orchestration
|
+-- shared/contracts/                     TypeScript integration contracts
|   +-- Workflow Graph validation
|   +-- Workflow Graph plan generation
|   +-- capability resolution
|   +-- pipeline intelligence and policy
|   +-- run/result/health types
|
+-- integrations/github-app/              Probot integration package
|
+-- Schemas/ups.schema.json                UPS Adapter Pipeline 1.0 JSON Schema
|
+-- cicd.ps1                               Legacy/local engine entry point
    +-- Modules/Detector/Detector.ps1
    +-- Modules/Engine/Plan.ps1
    +-- Modules/Adapters/Registry.ps1
    +-- Core/Process.ps1
    +-- Modules/Engine/Ups.ps1
    +-- report/config/workspace modules
```

The npm workspace is the monorepo's development/build organization. It does not mean the VS Code extension requires a separately installed Node.js runtime from the end user; the extension runs in the VS Code Extension Host. The PowerShell bridge is a separate optional integration and does require a compatible PowerShell executable and engine files.

## 4. Responsibility and contract overlap

### 4.1 Detection exists twice

- Native TypeScript analysis uses VS Code workspace file discovery with explicit include/exclude globs and caps (2,000 project evidence files, plus bounded CI discovery).
- The PowerShell detector recursively enumerates files and derives languages/framework hints from extensions and manifests.
- The two implementations do not expose one identical evidence model, confidence model, or complete technology vocabulary.

**Risk:** the dashboard and legacy engine can disagree about what a project contains. The native detector should be the default UX path, but the product needs one versioned evidence contract and shared conformance fixtures before the two providers can be compared or substituted reliably.

### 4.2 Planning exists twice

- Native TypeScript planner emits a declarative plan with `executionEnabled: false` and `approvalRequired: true`.
- PowerShell planner emits engine-specific steps with tool/command/status information.
- Shared contracts validate Universal Workflow Graph 1 and generate a graph plan, but the native plan model is not itself UPS and no verified end-to-end conversion was established by this inventory.

**Risk:** users may interpret a native recommendation as an executable pipeline even though it is currently a planning-only representation.

**Required rule:** all plans shown as executable must reference a validated, versioned execution contract and resolved capabilities. A recommendation is not an execution authorization.

### 4.3 Adapter capabilities are repeated

The UPS Adapter Pipeline 1.0 JSON Schema contains an adapter enum. The PowerShell UPS module has an allowed-adapter list and registry. Separately, the TypeScript Workflow Graph schema declares a dependency graph and raw executable metadata; it is never executed directly.

**Risk:** adapter IDs, schemas, and supported capabilities can drift across JSON Schema, TypeScript, and PowerShell.

**Recommendation:** introduce a canonical, versioned adapter/capability catalog and generate or conformance-test the language-specific representations. Do not maintain three hand-edited allowlists indefinitely.

### 4.4 Extension has a native path and a legacy path

The extension README states that first-run analysis and native planning work without PowerShell, while advanced legacy flows use an optional PowerShell engine. The extension code still contains engine discovery/configuration and commands that invoke that engine.

**Finding:** this is a legitimate transitional architecture, not yet the final zero-configuration experience. The native route should remain the primary user journey. Legacy engine discovery must never block dashboard startup, detection, or native planning.

## 5. Security and reliability observations

These are code observations, not a security certification.

### Positive controls observed

- Native analysis is described as read-only and does not run project scripts, builds, tests, or installs.
- Native planning uses file discovery limits and checks physical paths before reading package manifests.
- The engine bridge uses a structured process argument list with `shell: false`, bounded output capture, timeout and cancellation handling.
- The PowerShell process helper uses `UseShellExecute = false` and `ArgumentList`, with a timeout.
- UPS inspection resolves paths and validates that referenced files remain within the project root.
- The dashboard webview uses a nonce and a command allowlist for messages received from the webview.

### Gaps to address before broad execution

1. **Approval is not isolation.** An approved build/test command can still execute arbitrary project-defined scripts. Explain the exact command, working directory, environment exposure, network access and write scope before execution.
2. **Process output needs consistent redaction and bounds.** The PowerShell helper has a redaction function, but the inventory did not establish that every output path (native and legacy) applies the same redaction and size limits.
3. **Cancellation must cover process trees.** Verify child/descendant termination and cleanup on Windows, Linux and macOS.
4. **Workspace scanning needs cross-platform adversarial tests.** Include symlinks, junctions, case sensitivity, permission errors, huge workspaces, nested monorepos and files changing during scan.
5. **Native analysis should remain metadata-only by default.** Reading arbitrary source files, logs, environment files or secrets is outside the first-run requirement.
6. **Tool provisioning must be explicit and verifiable.** No silent downloads or execution of install scripts; verify origin, checksum/signature, version, consent and rollback.
7. **The extension UI must distinguish detected, inferred, supported, unavailable and tested capabilities.** A manifest hit is evidence of a technology, not proof that a build/test adapter works.

## 6. Package and licensing boundaries

Observed package boundaries:

- Root npm workspace: `shared/contracts`, `integrations/vscode`, `integrations/github-app`.
- Shared contracts package is marked private in npm metadata.
- GitHub App package uses Probot.
- Root and VS Code extension declare MIT in the inspected branch.

Implications:

- A private npm package is not the same thing as proprietary intellectual property or a commercial license.
- Existing MIT grants cannot be retroactively withdrawn from copies already distributed under that license.
- Do not move code into a folder and assume it has become proprietary.
- Before any commercial split, audit every file's authorship, license headers, dependencies, copied/generated material and contribution history.
- Keep the current license unchanged until an explicit, legally reviewed licensing decision is approved.
- A future proprietary service or module needs an intentional package/repository boundary, independent licensing and documented API contracts; it must not rely on ambiguous ownership of existing MIT code.

## 7. Decisions recommended for the next implementation phase

| Decision | Recommendation | Why |
|---|---|---|
| Default experience | Native VS Code path | Keeps first-run independent of PowerShell and remote services |
| Legacy engine | Optional execution provider during transition | Preserves existing functionality without making it a startup dependency |
| Contract authority | Versioned TypeScript/JSON contracts with conformance tests | Reduces cross-language drift |
| Detection | Common evidence schema; provider-specific detectors | Allows native and PowerShell implementations to be compared |
| Planning | One canonical plan contract; distinguish recommendation from executable pipeline | Prevents misleading UI and unsafe implicit execution |
| Adapter catalog | Canonical capability catalog with generated/verified projections | Avoids duplicated adapter allowlists |
| Execution | Separate planning, approval, execution and evidence stages | Approval must be explicit and contextual |
| Persistence | Local Project Passport first; optional sync later | Avoids premature backend/cloud dependency |
| Commercial split | No code/license split in this phase | Licensing audit and product validation must precede it |

## 8. Implementation roadmap from this inventory

### Phase A — Contract consolidation (next)
- Define versioned schemas for workspace evidence, technology capabilities, plans, adapter metadata, approval records, runs and evidence.
- Map existing TypeScript native plan, Universal Workflow Graph and PowerShell UPS Adapter Pipeline 1.0 into explicit contracts.
- Add golden fixtures for Node, Python, Go, Rust, Java/Gradle, .NET, PHP, Docker, mixed-language and empty workspaces.
- Add conformance tests that compare the native and PowerShell providers without requiring either to be the only implementation.
- Establish explicit compatibility/versioning rules.

### Phase B — Reliable first-run product
- Make the dashboard's states useful for empty, unknown, malformed, large and mixed workspaces.
- Display evidence, confidence, limitations, existing CI and next safe action.
- Add scan progress/cancellation and diagnostics without auto-opening noisy logs.
- Validate on Windows, Linux and macOS.

### Phase C — Controlled execution
- Resolve tool availability and wrappers without executing project code.
- Show exact proposed commands, inputs, cwd, environment scope and side effects.
- Require contextual approval for each execution class.
- Execute through a provider interface with timeouts, output bounds, redaction, cancellation and auditable results.
- Add an explicit non-sandbox warning unless a real isolation backend is active.

### Phase D — Project Passport and quality/security evidence
- Persist a local, versioned project record.
- Store technology evidence, plans, runs, findings, tool versions and timestamps.
- Export reproducible reports with scope and limitations.
- Add security and quality providers only when their coverage is tested.

### Phase E — Cloud/team/commercial capabilities
- Validate demand and operating costs before creating hosted services.
- Keep local-first and BYOK options.
- Design identity, synchronization, team permissions, audit and billing as separate services.
- Perform the full licensing/IP review before introducing proprietary packages.

## 9. Exit criteria for the architecture-consolidation phase

The next phase is not complete until:

- [ ] Native and legacy analysis emit the same versioned evidence shape for shared fixtures.
- [ ] Native and legacy planning produce compatible canonical plans, or document a deliberate provider limitation.
- [ ] UPS Adapter Pipeline 1.0 schema, adapter catalog and runtime registry are checked against one source of truth.
- [ ] The dashboard clearly labels recommendations versus executable steps.
- [ ] Missing PowerShell does not block native VS Code analysis/planning.
- [ ] No project code or secrets are transmitted externally without explicit consent.
- [ ] Cross-platform scan and process tests are passing with recorded evidence.
- [ ] The documentation matches the behavior of the built VSIX.

## 10. Explicit non-goals of this inventory

This document does not implement a backend, login, cloud execution, database, billing, AI provider, remote synchronization, sandbox, Marketplace publication, proprietary license, or a new certification scheme. It does not authorize merging the existing draft PRs. Those require separate design, implementation, validation and approval.


## 11. First contract-consolidation increment

The branch now contains the first additive implementation step:

- `shared/contracts/src/workspace-evidence.ts` defines a versioned `WorkspaceEvidenceSnapshot` with explicit read-only mode, technology evidence, CI providers, package-manager metadata, declared scripts, inspected-file count and warnings.
- `validateWorkspaceEvidence` rejects unknown fields, unsupported versions, unsafe absolute/traversal evidence paths, duplicate technology IDs, malformed capability declarations, oversized metadata and any attempt to mark execution as enabled.
- `integrations/vscode/src/workspaceAnalysis.ts` now emits this shared contract rather than maintaining a separate local result interface.
- `shared/contracts/src/workspace-plan.ts` defines and validates the shared declarative plan model.
- `integrations/vscode/src/nativePlan.ts` now consumes the shared plan types instead of defining a second local shape.
- Extension tests assert that normal, mixed, CI-present and unknown-workspace plans conform to the shared plan contract.
- Contract tests cover valid snapshots, version/field rejection, unsafe paths, duplicate technologies, execution capability rejection, bounds, immutability and empty script metadata; plan tests cover review-only invariants, approval requirements, duplicate IDs, unknown fields and collection bounds.

This is deliberately an **evidence contract**, not yet the canonical execution-plan contract. The native planner and UPS/PowerShell execution plan remain separate until a migration can preserve existing behavior and be tested end-to-end. No PowerShell behavior or UPS schema has been changed in this increment.

Validation evidence for commit `2503037b0273bffc37148a7c6176e759fe2075fe`:
- VS Code Extension CI run `46277404503`: **success** — contract build, extension typecheck, extension tests, shared-contract staging, VSIX file-list verification, package creation, VSIX integrity verification and artifact upload.
- Monorepo CI run `46277404356`: **success** — all-workspace typecheck, shared-contract tests, VS Code tests, GitHub App tests, PowerShell smoke test and all-workspace build.

This confirms automated CI for the code at that SHA. It does not replace manual VS Code UX validation, cross-platform testing on Windows/macOS, threat modeling, or a security audit.


## 12. Critical compatibility finding: two incompatible documents were both called UPS v1

A deeper cross-check found a more serious contract issue than duplicated adapter lists. The repository contained **two different pipeline document shapes**, both described in code/docs as UPS v1. The decision approved and applied in this branch separates them:

| Source | Required root fields | Execution model |
|---|---|---|
| `Schemas/ups.schema.json` + `Modules/Engine/Ups.ps1` | `schemaVersion: "1.0"`, `kind: "universal-pipeline"`, `project`, `steps` | Read-only inspection resolves adapter IDs; the separate engine planner/executor uses the adapter registry for its generated plan |
| `shared/contracts/src/workflow-graph-validator.ts` + `workflow-graph-plan.ts` | `version: "1"`, `name`, optional `trigger`, `jobs` | Universal Workflow Graph 1; jobs form a DAG and steps declare raw `run.executable` metadata |

These formats are not wire-compatible. A document valid under the PowerShell UPS Adapter Pipeline 1.0 schema is not valid under the Workflow Graph validator, and vice versa. The code, schema, editor labels and documentation now name the two formats separately.

**Severity at discovery: architecture blocker.** The naming conflict was subsequently resolved, and explicit metadata-only conversion was implemented in sections 16–17 below.

### Resolution status

1. **Preserved:** the existing adapter-based `Schemas/ups.schema.json` + PowerShell implementation remains **UPS Adapter Pipeline 1.0** for backward compatibility.
2. **Applied in this branch:** rename the TypeScript `version/name/jobs/run.executable` document model to **Universal Workflow Graph 1**. It no longer claims to validate the adapter-based UPS 1.0 format.
3. **Implemented later in this branch:** explicit, tested conversion functions now map only exact catalog matches and reject unsupported semantics. Never reinterpret raw commands as trusted adapters or vice versa.
4. **Implemented later in this branch:** separate fixtures and cross-format validator/converter tests distinguish both formats.
5. **Applied in this branch:** the VS Code graph inspector labels/docs identify Workflow Graph 1; the PowerShell inspector identifies UPS Adapter Pipeline 1.0.

No existing PowerShell UPS document or adapter execution behavior was changed. The TypeScript validator, plan generator, pipeline intelligence, capability resolver, VS Code inspector and schema/docs were renamed to Workflow Graph 1. Conversion was subsequently implemented as a separate metadata-only layer in sections 16–17.


## 13. Applied format separation

The approved naming decision is implemented in this branch:

- Preserved `Schemas/ups.schema.json` and `Modules/Engine/Ups.ps1` as **UPS Adapter Pipeline 1.0**, the read-only inspected adapter-declaration format. The separate PowerShell plan executor continues to use the shared adapter registry after approval.
- Renamed the TypeScript jobs/raw-executable model, validator, plan generator, capability resolver, policy evaluation, graph intelligence and VS Code inspector to **Universal Workflow Graph 1**.
- Added `shared/contracts/workflow-graph.schema.json`, `Docs/WORKFLOW_GRAPH_V1.md` and `Docs/WORKFLOW_GRAPH_INSPECTOR.md`.
- Removed the old TypeScript UPS-named validator/plan/schema and obsolete inspector modules so the two formats are no longer exported or presented under the same UPS name.
- Updated the VS Code command titles while retaining existing command IDs for compatibility.
- Reclassified the examples: `Docs/examples/ups-python.json` now demonstrates adapter-based UPS 1.0; `Docs/examples/workflow-graph-python.json` demonstrates Workflow Graph 1.
- Added a cross-format contract test proving that the Workflow Graph validator accepts its own fixture and rejects the UPS Adapter Pipeline fixture, while both JSON Schemas expose distinct root contracts.

**Important remaining boundary:** Workflow Graph 1 remains declarative analysis/planning metadata. Its `run.executable` fields must not be sent to a process runner directly. The converter introduced later is metadata-only; it does not authorize or trigger execution.

Validation after this refactor: an initial run exposed a stale import in `policy-engine.ts`, legacy tests still pointing to renamed files, and a missing `maxItems: 500` declaration in the UPS Adapter Pipeline schema. Those were corrected. On commit `6bcdacb1a85ba843c2fe94b56e9c8ba99a248cc0`, VS Code Extension CI run `46279112496` and Monorepo CI run `46279112511` both completed successfully. The VSIX artifact is `universal-cicd-vscode-0.9.2`, artifact ID `15317103873`, SHA-256 `66faebf904a82d8a3693e3428c536955bf411f915a7de08966d11c4fad501ae1` (expires 13 Dec 2026). Manual Extension Development Host UX validation, Windows/macOS validation and security review remain outstanding.


## 14. UPS adapter contract-to-runtime conformance increment

The UPS Adapter Pipeline 1.0 compatibility boundary now has a further automated guard:

- The existing schema enum is compared with the allowlist exposed by `Get-CicdUpsAllowedAdapters`.
- The same test now reads `Modules/Adapters/Registry.ps1` and checks that every schema-approved adapter ID has a concrete runtime registry definition.
- It also rejects runtime registry IDs that are not accepted by the UPS schema and checks that each discovered static definition declares a tool and a literal argument array.
- The Java/Maven-vs-Gradle conditional registry entries remain supported as multiple runtime definitions for the same public adapter IDs.

This closes an earlier gap: schema/allowlist parity alone did not prove that the executor registry actually resolved every approved adapter.

**Historical status at this increment:** the schema enum, allowlist and runtime registry were separate representations. Section 15 below supersedes this state by introducing the versioned canonical adapter catalog consumed by the PowerShell runtime and checked against the UPS schema.

No PowerShell runtime behavior, adapter command, UPS document, or Workflow Graph document was changed in this increment. No conversion or automatic execution was added.


## 15. Canonical adapter catalog increment

A versioned adapter catalog is now introduced at `Schemas/adapter-catalog.json`, with its JSON Schema at `Schemas/adapter-catalog.schema.json`.

The PowerShell runtime now consumes that catalog:
- `Modules/Adapters/Registry.ps1` loads and validates catalog metadata, rejects duplicate/malformed adapter definitions and resolves static or conditional tool/argument variants.
- `Modules/Engine/Ups.ps1` derives its UPS allowlist from the same catalog instead of maintaining a separate list.
- `Schemas/ups.schema.json` remains a published UPS contract projection; automated tests require its adapter enum to match the catalog exactly.
- The Java adapter variants explicitly choose Maven when `pom.xml` exists and retain Gradle as the previous fallback when it does not.
- `Tests/Smoke.ps1` now copies the schema/catalog assets into its isolated fixture and verifies that the catalog resolves all 45 adapter IDs, that Maven/Gradle selection remains correct, and that unknown adapter IDs remain rejected.

The catalog contains adapter IDs, ecosystem/category metadata, executable names and structured argument arrays. It is not a sandbox or permission grant. Existing execution approval and process controls remain in place.

**Compatibility:** adapter IDs and command definitions were preserved. This increment changes where the PowerShell runtime reads them, not what the adapters execute. The adapter catalog is now the authoritative runtime list; the UPS JSON Schema is kept in sync through CI conformance tests. The catalog JSON Schema and runtime validation provide separate format checks.

At the time of this increment, CI was pending. Later conversion work and CI evidence are recorded in sections 16–17 and the subsequent validation note. No cloud execution, new runner or automatic execution was added.


## 16. Explicit pipeline format conversion

The shared contracts package now exports two pure conversion functions:

- `convertWorkflowGraphToUps` maps Workflow Graph jobs/steps into UPS adapter declarations only when each executable and argument array exactly matches one unique entry in the canonical adapter catalog.
- `convertUpsToWorkflowGraph` resolves UPS adapter IDs from the same catalog and emits a Workflow Graph DAG.

The conversion preserves supported job dependencies and ordered steps. It rejects unsupported or lossy semantics instead of silently dropping them: trigger declarations, runner/capability requirements, job-level timeouts, continue-on-error, non-empty environment maps, disabled UPS steps, unknown/ambiguous commands, unsafe relative directories, ID collisions and format limits.

The result is an in-memory document plus structured warnings/errors. No file is written, no command is run, and no approval is created. For non-root working directories, the converter checks lexical relative-path safety; the PowerShell inspector must still verify directory existence and physical containment.

**Important distinction:** UPS 1.0 is currently a read-only inspected document format. The separate PowerShell `run` command executes a plan generated by the engine. This converter does not connect UPS documents to the executor. A future execution integration requires a separate approval and security design.

Automated tests cover both conversion directions, exact catalog matching, unsupported command rejection, unsupported graph semantics, disabled steps, Java conditional variants, unsafe paths and malformed catalogs. VS Code Extension CI run `46284035863` and Monorepo CI run `46284035898` both completed successfully on commit `1682c177c817bf1c58439d4b33925751a3af5ca4`. Later documentation-only changes triggered fresh CI runs; their completion is pending.


## 17. VS Code conversion workflow

The explicit converter is now exposed through the VS Code Command Palette as **Universal CI/CD: Converter formato de pipeline (sem execução)**.

- Reads one selected JSON file with a 1 MB limit.
- Detects Workflow Graph 1 versus UPS Adapter Pipeline 1.0 from the root shape.
- Loads the bundled adapter catalog (staged into the extension package) and scans only bounded project marker paths needed for conditional adapter resolution.
- Prints structured conversion warnings/errors to the Universal CI/CD Output channel.
- On successful conversion, asks the user before opening a Save dialog.
- Refuses to overwrite an existing destination and uses exclusive file creation; output is capped at 1 MB.
- The command only transforms data. It never runs commands, invokes PowerShell, grants approval or modifies the source document.

Nested Java manifests are reported because the current catalog's Maven/Gradle condition is resolved from workspace-root evidence; nested subprojects should be converted separately rather than guessing their toolchain.

The VSIX CI now stages the canonical adapter catalog alongside the contracts package and verifies that both are present in the packaged artifact.
