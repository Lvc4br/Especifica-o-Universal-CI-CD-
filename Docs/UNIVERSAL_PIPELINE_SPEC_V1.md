# UPS Adapter Pipeline 1.0

Status: **Draft contract**. This is the canonical format consumed by the existing PowerShell engine.

## Format

JSON Schema: `Schemas/ups.schema.json`.

Required root fields:
- `schemaVersion`: `"1.0"`.
- `kind`: `"universal-pipeline"`.
- `project.name`: project name.
- `steps`: ordered adapter steps.

Each step requires `id`, `name` and `adapter`. The adapter must be present in the PowerShell engine allowlist in `Modules/Engine/Ups.ps1`. Optional properties include `enabled`, `dependsOn`, `workingDirectory` and `timeoutSeconds`.

## Execution model

The engine validates the document, resolves each adapter through its allowlist, checks dependencies and project-relative working directories, then executes supported adapter operations through the existing engine process controls. Approval and the engine's existing safeguards still apply.

## Compatibility boundary

This format is **not** Universal Workflow Graph 1. It does not accept `version/name/jobs/run.executable`. The two schemas, validators and execution paths remain separate. No implicit conversion is performed.

Use `Docs/WORKFLOW_GRAPH_V1.md` for the separate graph-analysis format.
