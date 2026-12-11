# Universal Quality Engine

## Purpose

The Universal Quality Engine is the quality-analysis layer of Universal CI/CD. It provides independently invokable capabilities and a common result model. CI/CD orchestrates these capabilities but does not own their individual analysis logic.

## Capability boundaries

| Capability | Responsibility | Examples | Default behavior |
|---|---|---|---|
| Lint | Style, formatting and language conventions | ESLint, Ruff, Stylelint, SQLFluff, format checks | Read-only analysis; no autofix |
| Code analysis | Defects, type errors and security weaknesses | TypeScript checks, Go vet, Semgrep, CodeQL integrations | Read-only analysis |
| Structure audit | Project layout and architectural constraints | Required files, forbidden paths, dependency direction, layer boundaries | Read-only filesystem inspection |
| Build | Compilation, packaging and artifact preparation | Python build, npm build, Cargo build, CMake/Gradle build | Explicit execution approval |
| Tests | Runtime behavior and regression | Unit, integration and end-to-end suites | Explicit execution approval |
| CI/CD | Orchestration, policy and delivery | CI workflows, artifact publication and deployment | Explicit policy/approval gates |
| Quality Gate | Aggregate policy decision | Block on errors, warn on selected severities | No execution of project code |

A tool may contribute to more than one capability, but the capability and diagnostic category must remain explicit. For example, `go vet` is static code analysis, not formatting lint; `dotnet format --verify-no-changes` is formatting validation.

## Current implementation boundary

The CLI surfaces include `pwsh ./cicd.ps1 lint -ProjectPath <path>` and the worker-oriented `pwsh ./cicd.ps1 execute-capability -Capability <lint|code-analysis|build|test|security> -ProjectPath <path>`. Both plan by default; `-Approve` is required to execute. The capability command enables only the corresponding pipeline stage, applies a second exact capability filter, disables delivery and the standalone Quality Gate, and rejects delivery as a worker capability. VS Code now exposes `Universal CI/CD: Verificar qualidade e executar Lint`, which previews the plan and requires a separate modal approval before running allowlisted checks, plus `Universal CI/CD: Auditar estrutura do projeto`, which is read-only. Adapter metadata now declares `lint` or `code-analysis` independently from the legacy planner `check` category. The Lint command filters to `capability=lint`; code-analysis, tests, builds, security scans and delivery are excluded. It plans only by default; `-Approve` is required before tools run.

The planner retains the historical `check` category for compatibility, but adapter definitions and plan steps now carry an explicit capability. Lint and code analysis are distinct for selection and reporting. Ruff, RuboCop and Stylelint already produce normalized source-level diagnostics; additional native parsers remain future work. The VS Code dashboard reads the latest run-scoped `quality-gate-result.json` by its validated evaluation timestamp (`evaluatedAt`), using directory modification time only as a tie-breaker from `.cicd/runs/<RunId>/quality/` and displays the actual pass/block decision, evaluation time, severity counts and blocking count. It ignores malformed, oversized and symlinked report paths; no prior result is presented as a current execution.

## Structure audit (implemented first slice)

Run \`pwsh ./cicd.ps1 inspect-structure -ProjectPath <path>\`. It is read-only and never executes project code. By default it looks for \`.cicd/structure.rules.json\`; if no rules file exists, it reports inventory without policy findings. The JSON contract is documented by `Modules/Engine/structure-rules-v1.schema.json` and is:

\`\`\`json
{
  "schemaVersion": "1.0",
  "requiredFiles": ["README.md"],
  "requiredDirectories": ["src", "tests"],
  "forbiddenPaths": [".env", "private/credentials.json"]
}
\`\`\`

Paths are exact project-relative paths. Absolute paths, drive prefixes, colon segments, empty segments and \`.\`/\`..\` traversal are rejected. Reparse points/symlinks are not followed and produce a warning. Each rule list is limited to 500 entries and the rules file to 1 MiB. Common generated/dependency directories and Universal CI/CD-managed state directories (`.cicd/runs`, `.cicd/reports`, `.cicd/artifacts`, `.cicd/plans`, `.cicd/quality`) are excluded so prior executions cannot inflate scans or trigger future findings. Symlink/junction entries at those paths are still reported and never followed; path comparison follows the host filesystem's case rules. The scan is bounded (10,000 entries by default). Missing required paths and present forbidden paths are errors; the command exits non-zero when errors exist. This initial version does not infer architecture or dependency direction.

## Common diagnostic contract (target)

Every adapter should normalize findings to:

- `capability`: lint, code-analysis, structure, build, test, security or delivery
- `ruleId`: stable tool/rule identifier
- `severity`: error, warning, info or hint
- `message`: concise explanation
- `file`: project-relative path, when available
- `line` / `column`: one-based source location, when available
- `tool` and `toolVersion`: provenance
- `helpUri`: optional documentation reference
- `suggestion`: optional safe remediation guidance
- `suppression`: optional, explicit and auditable exception metadata

Paths must be normalized to project-relative form. Secrets and raw environment values must never be included in diagnostics or reports.

## Normalized diagnostic contract (implemented first slice)

The TypeScript contract is exported as `QualityDiagnostic` and validated by `validateQualityDiagnostic` from `@universal-cicd/contracts`. The versioned JSON Schema is `shared/contracts/quality-diagnostic-v1.schema.json`. It standardizes capability, stable rule ID, severity, message, safe project-relative file/line/column, tool provenance, HTTPS help links, suggestions and auditable suppression metadata. Unknown fields are rejected; file paths cannot be absolute, traverse parents or use Windows drive/backslash forms. The first native source-level producers are Ruff, RuboCop and Stylelint: `python-lint` requests Ruff JSON output, `ruby-lint` requests RuboCop JSON output, and `css-lint` requests Stylelint JSON output. They map stable rule identity, message, severity, safe project-relative file and source positions into the common diagnostic shape. Invalid JSON and unsafe paths produce blocking diagnostics. The Lint CLI prints these findings, and approved pipeline runs include them in the run-scoped gate input. The CLI report path is emitted before individual findings so integrations can reliably locate the structured report even when terminal output is large. The VS Code extension reads the bounded, workspace-contained run report and publishes file/line diagnostics into the Problems panel; malformed reports and unsafe paths are rejected. Other lint, static-analysis and security adapters still need native parsers.

## Quality Gate evaluator (implemented first slice)

The shared contract exports `evaluateQualityGate(diagnostics, policy, evaluatedAt)`. The PowerShell CLI now exposes `pwsh ./cicd.ps1 quality-gate -ProjectPath <path>` and consumes `.cicd/quality/diagnostics.json` plus `.cicd/quality-gate-policy.json` by default. `init` creates a conservative policy that blocks errors and always fails closed on malformed diagnostics. `inspect-structure` writes its normalized diagnostics to the default diagnostics file, providing the first end-to-end producer → gate path. Override the input, policy and report paths with `-QualityDiagnosticsPath`, `-QualityGatePolicyPath` and `-QualityGateReportPath`. The gate is read-only, writes an auditable JSON result and exits non-zero when policy-blocking findings or invalid diagnostics exist. The shared TypeScript evaluator remains deterministic via explicit evaluation time; the PowerShell CLI uses the current UTC time. Both honor only valid, unexpired suppressions with a reason. In an approved `run`, the executor converts failed, blocked or unimplemented check/test/build/security steps into normalized error diagnostics. When `.cicd/structure.rules.json` exists, it also performs a fresh structure audit. The combined diagnostics are written under `.cicd/runs/<RunId>/quality/`; stage-level failures are evaluated even when no structure rules file exists. The policy is evaluated before delivery and source-archive creation is blocked if any finding blocks or the gate fails. Each run has a GUID and a unique report filename; the run report records `PASSED`, `BLOCKED` or `SKIPPED` separately from whether the policy was actually evaluated, and includes direct paths to the run diagnostics and gate report. Output state directories and artifact destinations reject symlink/junction roots before writing. If neither structure rules nor failing stage results provide diagnostics, the gate is marked `SKIPPED`/not applicable rather than passed. The focused `lint` and `execute-capability` commands deliberately exclude this structure gate. The VS Code dashboard reads the latest run-scoped gate result, refreshes when reports change, and groups findings by observed capability (lint, build, test, security, etc.). The breakdown is explicitly findings-based: absence of findings does not claim that a capability executed. GitHub Checks publication and multi-capability aggregate status in CLI reports remain future work; the VS Code execution-history dashboard is implemented.

## Per-capability execution metadata (implemented first slice)

Every approved pipeline run result now carries the capability declared by its planned step (for example `lint`, `code-analysis`, `build`, `test`, `security` or `delivery`). The synthetic Quality Gate result is labeled `quality-gate`. This metadata is persisted in the run JSON under `.cicd/reports/`, including results marked `PASSED`, `FAILED`, `BLOCKED`, `SKIPPED` or `NOT_IMPLEMENTED`, so consumers can distinguish a capability's observed execution state from an empty diagnostics list. The VS Code dashboard consumes this metadata in its per-capability execution history, showing the latest 30 valid approved runs. GitHub Checks publication and equivalent per-capability status in CLI reports remain future work.

## Quality Gate policy

The gate consumes normalized findings and capability execution statuses. Its policy must be explicit and versioned:

- Errors may block a merge or later pipeline stage.
- Warnings may be non-blocking or block only when configured.
- Info and hints are informational by default.
- Missing tools, unsupported project types and skipped checks must never be silently represented as passed.
- Suppressions require a reason, scope and (when configured) expiry.
- A gate result must preserve the underlying findings and explain every blocking decision.

The gate does not make a project secure or correct; it reports the configured checks and their known coverage.

## Structure audit design

Structure rules should be declarative and project-scoped. Initial rule families:

1. Required/forbidden files and directories, including forbidden directory prefixes for layer boundaries.
2. Naming and directory conventions.
3. Dependency direction and forbidden imports.
4. Layer boundaries and module ownership.
5. Duplicate or conflicting project manifests.
6. Documentation and test coverage expectations.

Rules must support explicit exclusions, explain why each path matched, avoid following symlinks outside the project root, and enforce scan limits. The current read-only implementation supports exact required/forbidden paths plus `forbiddenPathPrefixes`, which matches a directory path and descendants using segment boundaries. Symbolic links and junctions are never followed; their own path is still checked against forbidden exact paths and prefixes. It does not parse imports, infer dependency graphs, or claim semantic architecture validation.

## Integration sequence

1. [x] Validate the independent lint CLI command end-to-end and normalize its adapter metadata.
2. [x] Split planner metadata into lint, code-analysis, build, test and security capabilities without changing the legacy planner category.
3. [ ] Expand the structure auditor with architecture/dependency rules and real project fixtures.
4. [ ] Normalize native tool output into source-level diagnostics under the common contract.
5. [x] Add the Quality Gate policy evaluator and tests.
6. [x] Surface the latest Quality Gate decision and severity counts in the VS Code dashboard.\n7. [ ] Surface per-capability status/findings in CLI reports and publish run outcomes to GitHub Checks. The VS Code dashboard history and findings views are implemented.
8. [ ] Add real fixtures and platform validation before marking language support as validated.

## Non-goals and safety

- No automatic code rewriting in the initial release.
- No executing arbitrary commands supplied by project configuration.
- No automatic approval or silent CI/CD deployment.
- Static scanners are not proof that a workspace contains no secrets.
- Docker is not treated as a virtual machine; host and daemon remain trusted.


The dashboard also renders a bounded diagnostic detail list (first 100 findings) with capability, severity, rule, message, safe relative source location, tool, blocking and suppression state. Text is inserted as text content rather than HTML. The diagnostics artifact has its own filesystem watcher so the view refreshes when the CLI writes it.

The dashboard clears previously rendered capability and diagnostic details when no valid latest Quality Gate report is available, avoiding stale findings after report removal or workspace changes.


## Capability execution history

The VS Code dashboard reads approved pipeline run reports from `.cicd/reports/*-run.json` and displays the latest 30 valid executions. Each report is validated for schema version, explicit `approved: true` and `performed: true` flags, run identifier, timestamp, exit code, bounded result count and file size; symlinked report files and paths outside the reports directory are rejected. Capability status is derived only from persisted result records (`PASSED`, `FAILED`, `BLOCKED`, `SKIPPED`, `NOT_IMPLEMENTED`), never from the absence of diagnostics. When several steps share a capability, the displayed state uses the most consequential outcome while retaining the number of steps. The history refreshes when run reports are created, changed or removed. Malformed individual reports are ignored without hiding other valid runs.


## GitHub Checks output mapping (formatter implemented, publication pending)

The GitHub App now has a pure formatter that converts a Quality Gate result and its normalized diagnostics into a Check Run title, summary and source annotations. The summary includes the evaluation time, severity totals, active suppressions, blocking count and fail-closed validation counts. Safe file/line findings map to GitHub annotations (error → failure, warning → warning, info/hint → notice), with a hard limit of 50 annotations per update and an explicit truncation note. Unsafe paths and invalid source locations are omitted from annotations rather than trusted.

The formatter is not wired to Probot or the Check Run publisher. It does not publish results or enable `Checks: write`; end-to-end publication still requires a trusted Quality Gate artifact producer, durable job/lease authorization, deployment configuration and a separate GitHub App permission review.

The idempotent Check Run publisher now has a tested handoff for an optional final Quality Gate payload. It accepts this only for a terminal success/failure job when `passed` agrees with the job state, validates the Check Run title/summary and annotation bounds, and then uses the existing durable authorization and publication-lock flow. The Probot webhook and worker are not yet wired to provide the trusted artifact, so no Check Runs are published automatically.
