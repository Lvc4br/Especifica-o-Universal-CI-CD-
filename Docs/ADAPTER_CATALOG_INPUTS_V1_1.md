# Adapter Catalog 1.1 — Explicit Workspace Inputs

Status: versioned schema plus disconnected host-side resolver/snapshot prototype. The canonical runtime loader, approval binding, and Docker provider are not integrated. The existing canonical catalog remains schema 1.0 and remains the only catalog accepted by the current execution path.

## Compatibility

- `Schemas/adapter-catalog.schema.json` remains schema 1.0 and is unchanged.
- `Schemas/adapter-catalog-v1.1.schema.json` is a separate opt-in schema revision.
- Every 1.1 adapter requires an `inputs` declaration. Existing 1.0 adapters are not implicitly upgraded and cannot be treated as having a safe input policy.
- No execution request V1 fields or approval digest semantics are changed by this schema-only addition.

## Input declaration

Each adapter's `inputs` object requires:

- `include`: 1–32 repository-relative POSIX glob patterns.
- `maxFiles`: 1–2,000.
- `maxFileBytes`: 1–10 MiB.
- `maxTotalBytes`: 1 byte–100 MiB.
- `fileTypes`: currently the literal `utf8-text`.

Optional `required` and `exclude` arrays are bounded and unique. Required paths must be a subset of the declared include set after normalization; this semantic rule must be enforced by the future host validator, not assumed from JSON Schema.

The schema rejects absolute paths, parent traversal segments, backslashes, and control characters at the pattern-string level. This is only an early syntax filter. A trusted host-side glob implementation must still define escaping, wildcard semantics, ordering, normalization, case-collision handling, and expansion limits. A broad pattern such as `**/*` is not safe by declaration alone: every expanded file must pass global deny rules, secret scanning, filesystem checks, and byte/file limits.

## Security and activation gates

The schema does not prove that selected files contain no secrets. It does not grant permissions, authorize execution, or provide a sandbox. The catalog digest must cover the complete 1.1 document and its input declarations. The exact resolved path list and file hashes must later be bound into a new versioned execution request and the single-use approval grant.

Until that work and adversarial Windows/Linux tests are complete, retain all current fail-closed gates: the Docker provider reports workspace files readable, the coordinator rejects it, and the VS Code command blocks before approval. Do not set `secretAccess` to `disabled` based on this schema.

## Host-side pattern expansion prototype

The VS Code integration now contains a deterministic resolver for this restricted glob grammar. It sorts directory entries and selected paths, supports segment wildcards `*` and `?`, and supports `**` only as a complete path segment. It applies adapter exclusions and a second global deny-list, requires each declared required pattern to select at least one eligible file, rejects symlinks and special filesystem entries, and enforces traversal, file-count, per-file, and aggregate-byte limits.

The resolver is still a disconnected host-side prototype. It does not read file contents, prove that files are secret-free, eliminate every filesystem race, create a snapshot, or authorize execution. Its output must be revalidated by the snapshot materializer immediately before copying. The Docker execution path remains blocked.

## Snapshot materialization prototype

`createAdapterWorkspaceSnapshot` now composes the resolver with the existing host-side snapshot copier. It materializes only the resolved paths, applies the same per-file/file-count/aggregate limits, and retains the existing path, hard-link, symlink, content-scanning, hash, and immutable-tree verification checks. The V1.1 declaration maxima were reduced to match those verifier limits (2,000 files, 10 MiB per file, 100 MiB total), rather than advertising limits the snapshot verifier cannot honor.

This is still not wired into the Docker execution command or approval broker. No snapshot identifier or manifest digest is yet included in the approved request, so the provider remains blocked and the capability must not be reported as secret-isolated.
