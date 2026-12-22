# VSIX Release and Installation Smoke Checklist

This checklist complements automated CI. It does not claim a GUI-based installation test unless one is actually performed.

## Automated checks
- [ ] Monorepo typecheck/build/test green.
- [ ] Extension CI test suite green.
- [ ] Shared contracts are staged inside extension output.
- [ ] VSIX ZIP integrity is verified.
- [ ] Embedded manifest name/version are verified.
- [ ] Extension entrypoint and contracts runtime are present.
- [ ] VSIX artifact is generated and retained.
- [ ] VS Code stable CLI installs the exact VSIX in an isolated profile.
- [ ] The extension appears with the expected publisher, identifier and version.
- [ ] The extension uninstalls cleanly from the isolated profile.
- [ ] The extension reinstalls successfully in the same isolated profile.

## Manual installation and upgrade smoke test (release candidate)
1. Download the CI artifact VSIX from the workflow run.
2. In VS Code, open Extensions view.
3. Use the Extensions view menu: Install from VSIX.
4. Select the downloaded file and confirm installation.
5. Reload VS Code if prompted.
6. Confirm Universal CI/CD appears in Explorer.
7. Open the dashboard and confirm it renders without an extension-host error.
8. Open UPS Inspector against a valid sample; confirm it remains plan-only.
9. Open Output > Universal CI/CD and inspect any errors.
10. Repeat with an invalid UPS file and verify diagnostics rather than execution.
11. Uninstall the extension after testing if this is a disposable environment.
12. For upgrade validation, install the previous published VSIX first, then install the candidate VSIX and confirm the candidate version is active without losing intended user settings.

## Safety boundaries
- Do not execute declared job steps during this smoke test.
- Do not connect to or reserve remote runners.
- Do not use real secrets.
- Do not treat successful VSIX installation as validation of the PowerShell engine, remote execution, approval enforcement, or production readiness.

## Evidence
Record VS Code version, OS, artifact version, workflow run, date, and outcomes for each item. The automated CLI lifecycle smoke uses a fresh temporary user-data directory and extensions directory on Ubuntu; it covers install, uninstall and reinstall, but not GUI rendering, upgrade from a previous release, Windows/macOS installation, or preservation of user settings. Those remain manual release-candidate checks.
