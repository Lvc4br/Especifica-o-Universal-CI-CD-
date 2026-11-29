# Project Passport 1.0

Status: **local-first implementation**. The Project Passport is a versioned, privacy-minimized record of the technical shape and planning history of one workspace.

## What it stores

- Local workspace fingerprint (SHA-256 of the canonical workspace root; the original path is not stored).
- Project display name, creation/update timestamps and revision number.
- Technology IDs/labels/confidence and workspace-relative evidence paths.
- Recognized CI providers and package-manager name.
- Script names only; declared script command strings are not stored.
- Current declarative Workspace Plan and a bounded history of analysis refresh events.

## What it does not store

- Source-code contents or arbitrary file contents.
- Absolute workspace paths.
- Script command strings, environment values, credentials or secrets.
- Remote identity, cloud state, telemetry or synchronized records.

## Storage and user experience

- Stored in VS Code's workspace-scoped `workspaceState`, under the versioned key `universalCicd.projectPassport.v1`.
- Updated after the user runs the native **Prepare workspace plan** analysis.
- View it with **Universal CI/CD: Ver Project Passport (local)**.
- No project file is created or modified by the Passport feature.
- No database, login, backend or cloud service is involved.

## Validation and evolution

The contract is `ProjectPassportSnapshot` in `shared/contracts/src/project-passport.ts`. It validates schema version, fingerprint, timestamps, revision, bounded collections, relative evidence paths and nested Workspace Plan data. Event history is capped at 50 entries.

A future migration must use explicit schema versions and preserve the old snapshot until the new one validates. Export, team synchronization and cloud persistence are intentionally out of scope for this increment.
