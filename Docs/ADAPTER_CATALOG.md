# Universal CI/CD — Adapter Catalog 1.0

Status: **initial catalog and parity gate**. This file is the canonical inventory of adapter IDs and their user-facing metadata for UPS Adapter Pipeline 1.0.

## Scope

- 45 registered adapter IDs across language, quality and security categories.
- Each entry records ecosystem, stage, primary tool, implementation status, validation maturity and known applicability conditions.
- The catalog does not contain executable argument vectors, credentials or permission to run code.
- `Modules/Adapters/Registry.ps1` remains the source of runtime executable/argument definitions during this migration.
- `Schemas/ups.schema.json` and `Modules/Engine/Ups.ps1` remain compatibility projections that must match the catalog.

## Trust model

- Adapter execution class: local process.
- Approval is required before execution.
- Default execution is disabled until approved.
- A listed adapter is not a guarantee that its tool exists or that it supports every project.
- `implemented` means a runtime mapping exists; `not-universally-validated` means cross-platform/ecosystem coverage must not be overstated.
- Missing project scripts or prerequisites must be reported as not applicable/unavailable, never as a successful execution.

## Consistency gate

`shared/contracts/test/adapter-catalog-parity.test.cjs` compares the catalog IDs against:
1. The adapter enum in `Schemas/ups.schema.json`.
2. The allowlist returned by `Get-CicdUpsAllowedAdapters` in `Modules/Engine/Ups.ps1`.
3. The runtime keys in `Modules/Adapters/Registry.ps1`.

The current catalog is the canonical ID inventory, but these projections are not generated automatically yet. The parity test blocks silent drift. Automated generation of the schema and PowerShell allowlist is a follow-up step after the catalog's metadata and ownership are reviewed.
