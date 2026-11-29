# Universal CI/CD Project Passport 1.0

Status: **Shared contract implemented; local persistence and VS Code UI are the next increment.**

## Purpose

Project Passport is a versioned, local-first technical identity for a workspace. It records observed metadata and the evolution of workspace analysis without copying source code, absolute paths, credentials, environment variables or raw logs.

## Contract

Schema: `shared/contracts/project-passport.schema.json`.

A Passport contains:
- A generated passport ID and display-only project identity.
- A current `WorkspaceEvidenceSnapshot` with technology evidence, confidence, CI systems, package manager, declared scripts, inspected-file count and warnings.
- A bounded history of the previous 50 snapshot summaries.
- A monotonically increasing revision.
- An explicit `assessment.status = "not-assessed"`.

The history stores summary metadata, not repeated full snapshots. The current snapshot is the only full evidence snapshot.

## API

- `createProjectPassport(input)` creates revision 1 after validating the workspace evidence.
- `refreshProjectPassport(passport, input)` moves the current snapshot into history, sets a new current snapshot and increments the revision.
- `validateProjectPassport(value)` validates serialized or untrusted Passport data.

These are pure contract functions. They do not read files, write storage, transmit data, certify a project or execute code.

## Privacy and safety

- No absolute workspace path is stored; only the folder display name is kept.
- Evidence paths must be workspace-relative and cannot traverse outside the workspace.
- No source contents, secrets, environment values or raw logs are stored.
- The history is capped at 50 entries.
- Refresh resets the assessment to `not-assessed`; no maturity or certification claim is made by this contract.
- A Passport is technical evidence, not proof that a project is secure, production-ready or free of vulnerabilities.

## Next implementation increment

The VS Code extension will persist the Passport in workspace-scoped local extension state, provide explicit refresh/export commands, and never create or overwrite a workspace file without user confirmation. Optional cloud synchronization is out of scope for v1.
