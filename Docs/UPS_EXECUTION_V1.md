# UPS Adapter Pipeline 1.0 — Controlled Execution

This document describes the first approved execution path for UPS Adapter Pipeline 1.0. It is separate from Universal Workflow Graph 1.

## Commands

Simulation (default; no tool is launched and no execution report is written):

```powershell
pwsh ./cicd.ps1 run-ups -ProjectPath "D:\Projetos\MeuApp" -UpsPath ".cicd/pipeline.ups.json"
```

Explicit execution approval:

```powershell
pwsh ./cicd.ps1 run-ups -ProjectPath "D:\Projetos\MeuApp" -UpsPath ".cicd/pipeline.ups.json" -Approve
```

The `-Approve` switch is mandatory for execution. The VS Code command `Universal CI/CD: Executar UPS Adapter Pipeline 1.0 (revisão e aprovação)` shows the steps and registered tools, requires a modal confirmation, and binds approval to the exact SHA-256 file content. The PowerShell engine independently verifies that digest immediately before execution.

## Execution safeguards

- The document is revalidated immediately before planning/execution.
- Only adapter IDs in the versioned catalog and PowerShell allowlist are accepted.
- Runtime executable names and argument arrays come from `Modules/Adapters/Registry.ps1`; the UPS document cannot supply arbitrary commands.
- Dependencies are executed in dependency-first order.
- If a dependency fails, times out, is blocked or is not implemented, its dependent step is blocked; independent steps can continue.
- Disabled steps are skipped.
- Working directories are resolved physically and must remain inside the project root.
- Per-step timeout is capped at 3600 seconds; the global timeout is bounded by the CLI.
- Processes use argument vectors with shell execution disabled; stdout/stderr are bounded by the existing process layer and pass through heuristic secret masking.
- Execution reports are written to `.cicd/reports/*-ups-run.json` and include the SHA-256 digest of the exact bytes parsed and executed.

## Trust boundary

The engine is **not a sandbox**. Approved adapters execute local tools with the operating-system permissions of the current user. Build systems, package managers and scanners may run project scripts or plugins. Review the project, its dependencies and the adapter plan before approving.

The inspector and native analysis remain read-only. A valid UPS document does not imply approval. The CLI approval switch records user intent for that invocation; the VS Code digest prevents post-review file changes from being executed. Neither mechanism is a cryptographic identity or a guarantee that the process is safe.
