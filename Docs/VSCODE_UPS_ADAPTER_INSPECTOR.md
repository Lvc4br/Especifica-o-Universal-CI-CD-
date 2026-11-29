# VS Code — UPS Adapter Pipeline 1.0 Inspector

The extension provides a native, local, read-only inspector for **UPS Adapter Pipeline 1.0**.

## Command

Run **Universal CI/CD: Inspecionar UPS Adapter Pipeline 1.0 (nativo, somente leitura)** from the Command Palette and select a JSON file.

## Behavior

1. Opens a local file picker; no workspace configuration is required.
2. Accepts regular files up to 1 MB and rejects symbolic links.
3. Parses the document and validates it with `validateUpsAdapterPipeline` from `@universal-cicd/contracts`.
4. Checks schema version, project metadata, adapter IDs from the generated catalog, step IDs, dependencies, cycles, enabled/disabled relationships, relative working directories and timeout bounds.
5. Displays the declared adapter plan. It does not resolve or launch tools.

## Trust boundary

- No PowerShell process is started.
- No declared adapter is executed.
- No runner, cloud provider or external service is contacted.
- A valid document is not approval to execute.
- The optional PowerShell engine remains the runtime executor for UPS Adapter Pipeline 1.0 and retains its existing approval/process safeguards.

For the separate TypeScript dependency DAG, see [Universal Workflow Graph 1](WORKFLOW_GRAPH_V1.md).
