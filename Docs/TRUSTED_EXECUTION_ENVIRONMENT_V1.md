# Trusted Execution Environment v1

Status: **implemented for the opt-in local command**.

- Global machine-scoped `trustedEnvironmentKeys` allowlist, default empty.
- Only values for explicitly requested and allowed key names are copied from the Extension Host environment. The entire process environment is never inherited.
- Secret-like names (secret, token, password, credential, private key, auth, API key) and runtime code-injection variables (`NODE_OPTIONS`, `PYTHONPATH`, `LD_PRELOAD`, `JAVA_TOOL_OPTIONS`, `MAVEN_OPTS`, `GRADLE_OPTS`, shell startup variables, and prototype keys) are rejected at builder, approval, and runner boundaries.
- Environment key names appear in the approval preview; values are never displayed or logged.
- Environment values are bounded and reject NUL bytes.
- Executable mapping values may be absolute path strings or host-owned `{ path, prefixArgs }` objects. Prefix arguments are copied into the ExecutionRequest before approval, so the exact full argv is visible.
- No shell or PATH search is introduced. The host must map IDs to absolute executables; for Windows npm, the user may map `npm` to `node.exe` and provide the absolute npm-cli.js path in `prefixArgs`.

Changes to the environment allowlist or executable map are included in the policy revision. If either changes while the approval modal is open, approval is invalidated.

These controls do not sandbox project code. A tool such as npm may intentionally invoke project-defined scripts and subprocesses after approval.