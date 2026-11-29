# VS Code Trusted Local Execution Command v1

Status: **implemented behind a global opt-in setting; default remains disabled**.

## Command

`Universal CI/CD: Executar etapa com adapter confiável (aprovação explícita)`

The command:
1. Requires an open workspace and the global `universalCicd.enableTrustedLocalExecution=true` setting.
2. Reads only global `trustedAdapterIds` and `trustedExecutablePaths` settings. Workspace settings cannot enable execution or replace trusted binaries.
3. Loads the catalog staged inside the installed extension package.
4. Opens a Workflow Graph JSON file physically contained in the workspace and validates it.
5. Lets the user select one job/step.
6. Resolves the step only through an exact catalog tool/argument match. Ambiguous commands are rejected unless the step ID exactly names one of the matching catalog adapter IDs.
7. Shows a modal preview with the adapter, executable ID, JSON-escaped argument vector, working directory, environment keys, limits, side effects, and the warning that approval is not a sandbox.
8. Invokes the host coordinator only after the user chooses **Aprovar uma vez**.
9. Writes only redacted stdout/stderr previews and the execution receipt metadata to the Output Channel.

## Required global configuration

- `universalCicd.enableTrustedLocalExecution`: boolean, default `false`.
- `universalCicd.trustedAdapterIds`: explicit adapter ID allowlist, default empty.
- `universalCicd.trustedExecutablePaths`: map from catalog executable IDs (for example `node`, `npm`, `ruff`) to absolute host binary paths, default empty. Values may be a path string or `{ "path": "...", "prefixArgs": ["..."] }` for interpreter-based tools such as npm-cli.js via node.exe.
- `universalCicd.trustedEnvironmentKeys`: explicit list of non-secret host environment key names, default empty. Only those values are passed; credential-like names are rejected.

These settings are machine-scoped. The executable map and adapter allowlist are included in the policy revision so changes while the approval modal is open invalidate the request.

Example for the global User Settings JSON (adapt the absolute paths to the machine):

```json
{
  "universalCicd.enableTrustedLocalExecution": true,
  "universalCicd.trustedAdapterIds": ["python-lint", "js-tests"],
  "universalCicd.trustedExecutablePaths": {
    "ruff": "C:/Tools/ruff.exe",
    "npm": {
      "path": "C:/Program Files/nodejs/node.exe",
      "prefixArgs": ["C:/Program Files/nodejs/node_modules/npm/bin/npm-cli.js"]
    }
  },
  "universalCicd.trustedEnvironmentKeys": ["PATH", "SystemRoot", "TEMP", "TMP"]
}
```

The npm CLI path is installation-specific. The executable path map and prefix arguments are host-owned settings and appear, directly or through the final argument preview, in the approval flow. Do not place these values in workspace settings.

## Security limits

- No environment variables are passed to child processes in this v1 command.
- No PATH lookup is performed; binaries must be explicitly configured by absolute path.
- Workflow-provided executable, args, cwd, and env are never used as process arguments; they must exactly match catalog definitions.
- No GitHub App webhook, pull request event, remote worker, or automatic CI path invokes this command.
- Execution remains local to the Extension Host and requires per-step modal approval.
- The runner is not a sandbox. It does not enforce CPU/memory quotas or descendant process counts, and process-tree termination is best-effort. Do not use it for untrusted code without OS-level isolation.
