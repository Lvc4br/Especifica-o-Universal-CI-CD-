# VS Code — UPS Adapter Pipeline 1.0 Approval

## Command

Run **Universal CI/CD: Executar UPS Adapter Pipeline 1.0 (revisão e aprovação)** from the Command Palette.

## Review and approval flow

1. Select a local UPS JSON file.
2. The extension requires a regular file no larger than 1 MB, rejects symbolic links and verifies the file is inside the physical workspace root.
3. The shared TypeScript validator checks the UPS Adapter Pipeline 1.0 contract and catalog adapter IDs.
4. The preview displays enabled/disabled steps, adapter IDs, registered tools, working directories, dependencies and declared timeouts.
5. A modal warning explains that execution uses local OS permissions and is not sandboxed.
6. Only the explicit **Aprovar e executar** action passes `-Approve` to the engine.
7. The extension computes SHA-256 over the exact file bytes before the modal and checks them again after the modal.
8. PowerShell independently compares the expected digest immediately before execution. If the file changed after approval, the run is rejected.

## What is not approved

- A valid schema alone does not authorize execution.
- Merely opening the inspector does not execute anything.
- Closing the modal or choosing Cancel does not start PowerShell.
- Changes to the UPS file after review invalidate the approval.
- The feature does not upload the pipeline, code or reports to a cloud service.

## Trust boundary

The engine is not a sandbox. Approved adapters run local tools with the current user's operating-system permissions. Build systems, package managers and plugins may execute project code. Review the repository, dependencies and adapter list before approving.

The digest binds consent to the exact UPS file content; it is not a cryptographic user identity, a malware scan or a guarantee that the process is safe.
