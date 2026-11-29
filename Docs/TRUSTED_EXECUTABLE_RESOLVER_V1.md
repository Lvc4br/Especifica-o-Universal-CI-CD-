# Trusted Executable Resolver v1

Status: **implemented as a host-owned explicit path registry; not wired to workspace settings or a VS Code command**.

- Maps stable executable IDs from the packaged adapter catalog to absolute host-configured binary paths, with optional host-owned prefix arguments for interpreter-based tools.
- Performs no PATH search and does not read paths from workflow JSON, workspace files, webviews, task scripts, or webhooks.
- Resolves symlinks physically and verifies the target is a regular file.
- Rejects unknown IDs, relative paths, malformed identifiers, directories, and oversized mappings.

The Extension Host must build this map from trusted user/global configuration or administrator-managed paths. Workspace-level configuration must not be allowed to change the executable map. A successful path resolution proves only that a configured file exists; it does not sandbox the process.

Example host composition:

```ts
const executableResolver = new TrustedExecutableResolver({
  node: userGlobalSettings.nodePath,
  npm: userGlobalSettings.npmPath,
  ruff: userGlobalSettings.ruffPath
});
const resolveExecutable = (id: string) => executableResolver.resolve(id);
```

Do not populate this map from workspace configuration or an adapter's untrusted `run.executable` field.