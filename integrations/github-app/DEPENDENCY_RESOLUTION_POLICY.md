# Remote runner dependency resolution policy

## Status

- Decision: initial remote execution must not resolve or install project dependencies.
- Default sandbox egress: `deny-all`.
- Runner image: not yet built or published.
- Production execution: disabled.
- This document defines a security boundary and an acceptance requirement; it does not claim dependency installation is implemented.

## Why this is a blocker

The GitHub source resolver transfers the exact pull-request source tree into a fresh Vercel Sandbox. The current provider explicitly denies outbound network access. The runner image is expected to contain reviewed language runtimes and approved command-line tools, but that does not mean it contains each project's package dependencies.

For example, having Node.js and npm in the image does not install a repository's locked npm packages. Having Python and Ruff does not install a project's imported modules or test dependencies. The same distinction applies to Composer, Bundler, Maven, Gradle, Cargo, NuGet, and other ecosystems.

Consequently, the current integration is not yet a universal project build/test environment. A missing dependency may cause a capability to fail. Do not silently enable unrestricted network access to make such failures disappear.

## Initial safe operating mode

The local engine now performs one conservative, read-only preflight scoped only to the explicit JavaScript adapter steps `js-lint`, `js-tests`, and `js-build`: it validates dependency section shapes, package names and non-empty string specifications (including optional dependencies), then, if `package.json` declares required dependencies, marks the step `BLOCKED` before execution when `node_modules`, a direct required package directory or its valid JSON manifest is absent. This checks manifest shape only; it does not interpret npm range syntax or resolve aliases/workspaces. `optionalDependencies` entries are validated for safe names and non-empty string specifications but are not required to exist in `node_modules`. Other ecosystems are not yet dependency-verified; their adapters are not subjected to JavaScript manifest checks. In particular, Python Ruff lint and PHP `composer validate` do not require project dependency preflight. It rejects malformed/oversized or linked manifests, linked/non-directory `node_modules`, and linked path segments (including scoped-package parents). It does not verify transitive dependency completeness, lockfile integrity, or package provenance, and it is not a dependency resolver. Python Ruff lint is allowed because it uses the trusted standalone Ruff tool and does not require project imports. Python tests and builds are blocked until the engine can validate the project dependency environment without partially parsing PEP 508 requirements or executing project code. PHP `composer validate` is allowed without `vendor`; Composer lint/test scripts are blocked because their installed dependencies and script behavior are not verified by this preflight. Unknown Python/PHP steps fail closed. Other ecosystems still do not have equivalent manifest-aware checks. JavaScript steps outside the three explicitly allowlisted IDs fail closed until a step-specific policy is reviewed.

Until a separately reviewed dependency resolver exists:

1. Keep sandbox egress set to `deny-all`.
2. Do not run package-manager install, restore, update, or bootstrap commands automatically.
3. Do not run lifecycle hooks or repository-provided dependency setup scripts as a trusted preflight.
4. Treat the image's preinstalled tools and runtimes as trusted, versioned image contents only.
5. Treat all repository files, manifests, lockfiles, build scripts, test scripts, and vendored dependencies as untrusted input.
6. If a capability needs a dependency that is not already available in the isolated workspace or approved image, report the capability as unavailable/blocked. Do not broaden the network policy or pass control-plane credentials to the guest.
7. Never describe the runner as universally compatible until supported language/runtime versions, package dependency behavior, and offline failure modes have explicit tests.

## Future dependency-resolution design requirements

A future resolver must be a separately authorized capability and must not weaken the default sandbox policy. Before implementation, compare at least these approaches:

- **Verified offline cache:** resolve packages outside the execution guest, verify lockfile integrity and package hashes, then transfer a bounded immutable cache/artifact into the guest.
- **Dedicated dependency-fetch stage:** use a separate disposable environment with no repository execution, strict registry/host allowlists, bounded downloads, lockfile-only resolution, package integrity verification, and no reusable credentials in the build guest.
- **Explicit user-provided dependencies:** allow a trusted maintainer to supply a prebuilt dependency artifact with a manifest, provenance, and digest.

Any selected approach must address ecosystem-specific lockfiles, registry redirects/mirrors, package integrity, transitive dependencies, lifecycle/build hooks, cache poisoning, artifact size, timeouts, and private package authentication. Private registry credentials must never be exposed to repository-controlled build/test processes. Package installation scripts must not be treated as trusted merely because the package manager downloaded the package from an approved registry.

## Required acceptance tests before enabling dependency resolution

- A project with a complete verified offline dependency cache can run its declared capability without egress.
- Missing or mismatched lockfiles fail closed.
- Modified package content fails integrity verification.
- Registry redirects to unapproved hosts are rejected.
- Dependency resolution cannot read GitHub App, worker, database, signing, or deployment credentials.
- Build/test processes cannot access dependency-fetch credentials.
- Oversized dependency graphs, archives, decompression bombs, and excessive file counts are rejected.
- Cache keys bind to ecosystem, lockfile digest, platform/architecture, runtime/toolchain versions, and resolver policy.
- Cache entries are immutable and provenance-verified before use.
- Cancellation, timeout, lease loss, and cleanup failure leave no reusable credential or orphaned dependency environment.

## Current limitation

The local preflight intentionally blocks Python tests/builds and PHP lint/tests until their dependency environments can be verified safely; this is an explicit capability limitation, not a claim that those commands are dependency-free. The current source resolver, Vercel Sandbox provider, approved executor, and PowerShell runner entrypoint are integration foundations only. They do not implement project dependency installation, offline cache hydration, registry proxying, or dependency provenance. Remote execution must remain disabled until the runner image, dependency behavior, dispatch lifecycle, and end-to-end security tests are complete.
