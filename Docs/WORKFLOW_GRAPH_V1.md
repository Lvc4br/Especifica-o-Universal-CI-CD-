# Universal Workflow Graph 1

Status: **Draft contract**. A declarative DAG for graph analysis and future provider planning. It is not the PowerShell engine's UPS format and does not authorize execution.

## Format

JSON Schema: `shared/contracts/workflow-graph.schema.json`.

Top-level fields: `version: "1"`, `name`, optional `description` and `trigger`, and a `jobs` map.

Jobs may declare `needs`, `runsOn`, `timeoutSeconds`, `continueOnError` and ordered `steps`. Each step declares an `id`, optional `name`, and `run` object with `executable`, `args`, optional `cwd` and `env`.

## Safety invariants

1. The validator rejects unknown fields, malformed declarations, duplicate IDs, missing dependencies and dependency cycles.
2. A Workflow Graph is data, not permission to run a process.
3. The VS Code inspector, planner, DAG intelligence and capability resolution are analysis-only.
4. A future executor must not run `run.executable` directly merely because a document validates.
5. Execution must use an explicit provider/adapter allowlist, policy checks, path validation, bounded process handling and contextual approval.
6. Environment values are not a secret store. Secret injection must be external, explicit and policy-controlled.
7. The format is not a sandbox and does not establish trust in project code.
8. Unsupported provider semantics must be reported, not silently ignored.

## Relationship with UPS Adapter Pipeline 1.0

The PowerShell engine's canonical pipeline is **UPS Adapter Pipeline 1.0**, defined in `Schemas/ups.schema.json`. It uses `schemaVersion: "1.0"`, `kind: "universal-pipeline"`, `project` and `steps`; each step selects a registered adapter ID.

Universal Workflow Graph 1 instead describes a dependency DAG and executable/argument metadata. The two formats are intentionally incompatible. A future converter must use explicit mappings, reject unsupported semantics and produce a reviewable report. Raw executable declarations must never be treated as trusted adapter IDs.

## Status

The TypeScript validator, deterministic planner, dependency intelligence and capability analysis operate on this format. The VS Code graph inspector reads this format only. PowerShell inspection/execution remains on UPS Adapter Pipeline 1.0.
