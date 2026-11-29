# UPS Adapter Pipeline 1.0

Status: **Draft contract**. This is the adapter-identified pipeline document format validated and inspected by the existing PowerShell engine.

## Format

JSON Schema: `Schemas/ups.schema.json`.

Required root fields:
- `schemaVersion`: `"1.0"`.
- `kind`: `"universal-pipeline"`.
- `project.name`: project name.
- `steps`: ordered adapter declarations.

Each step requires `id`, `name` and `adapter`. The adapter ID must exist in the canonical catalog `Schemas/adapter-catalog.json`. Optional properties include `enabled`, `dependsOn`, `workingDirectory` and `timeoutSeconds`.

## Current engine behavior

The current PowerShell command `inspect-ups` validates and inspects a UPS document in **read-only mode**. It checks the schema version, adapter allowlist, dependencies, working-directory containment and limits. It does not execute the UPS document and does not change project files.

The PowerShell `run` command executes the engine's separately generated project plan through the allowlisted adapter registry, after explicit approval. It does **not** consume or execute the UPS document as its execution plan. The shared adapter catalog is used by both the UPS inspector's allowlist and the runtime adapter resolver, but these are distinct flows.

## Compatibility boundary

This format is **not** Universal Workflow Graph 1. It does not accept `version/name/jobs/run.executable`. The two schemas, validators and inspection/planning paths remain separate. No implicit conversion is performed.

Use `Docs/WORKFLOW_GRAPH_V1.md` for the separate graph-analysis format.

## Safety

A valid UPS document is structured input, not proof that its declared project is safe. Inspection is not execution authorization. The adapter catalog is not a sandbox. Any future UPS execution feature must be designed separately with explicit approval, process limits, output handling, path validation and cross-platform security tests.
