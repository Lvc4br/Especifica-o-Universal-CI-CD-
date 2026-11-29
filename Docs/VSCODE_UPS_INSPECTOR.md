# VS Code — Universal Workflow Graph Inspector

The VS Code graph inspector reads **Universal Workflow Graph 1** only. It does not inspect UPS Adapter Pipeline 1.0 documents.

## User flow

1. Run **Universal CI/CD: Inspecionar Workflow Graph (somente leitura)** from the Command Palette.
2. Select a JSON document.
3. The extension validates it through `@universal-cicd/contracts`.
4. For a valid document, it generates a deterministic plan-only graph and analyzes its dependency DAG.
5. The report is shown in the Universal CI/CD Output channel and a read-only graph panel.

## Defensive limits

- Selected file: 1 MB.
- Jobs: 500.
- Report: 100,000 characters.
- At most 100 validation issues are printed.

## Trust and execution boundary

The inspector never launches a declared executable, invokes PowerShell, contacts or provisions a runner, resolves secrets, approves a pipeline or grants execution authorization. Executable names and argument arrays are untrusted declarations only.

A valid Workflow Graph is not a sandbox, execution approval or proof that its commands are safe.

## Separate PowerShell UPS inspector

Use **Universal CI/CD: Inspecionar UPS Adapter Pipeline 1.0 pelo motor PowerShell (somente leitura)** for the adapter-based format defined by `Schemas/ups.schema.json`. This command requires the optional PowerShell engine and does not accept Workflow Graph documents.
