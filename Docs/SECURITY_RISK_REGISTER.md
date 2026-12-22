# Security & Risk Register

This register is a living planning artifact, not a security certification.

| ID | Risk | Current mitigation / boundary | Next action |
|---|---|---|---|
| S-01 | Untrusted pipeline command execution | Execution is gated/limited to existing local approved workflow; remote execution not enabled | threat model; adversarial testing; isolate runner |
| S-02 | Shell injection | use argument arrays and shell:false in TS adapter | regression tests and review all process calls |
| S-03 | Secret exposure | no secret resolution in UPS planner/resolver | secret lifecycle, masking, scope and rotation design |
| S-04 | PR event spoofing/replay | webhook signature, dedupe foundations documented; not yet live end-to-end | validate signature, replay, delivery IDs and idempotency |
| S-05 | Stale PR commit results | orchestration state has stale-SHA contract | test races, retries and terminal transitions |
| S-06 | Runner compromise/lateral movement | remote runners not active | ephemeral isolation, network policy, credential isolation |
| S-07 | Excessive permissions | GitHub App permissions should be minimal; inactive capabilities | permission audit and deployment checklist |
| S-08 | AI data leakage or prompt injection | AI optional, planned opt-in and data minimization | threat model, provider controls, redaction and evals |
| S-09 | Output/log leakage | bounded output documented in local adapter | secret scanning, redaction tests, retention policy |
| S-10 | Dependency supply chain | CI and package foundations | lockfiles, SBOM, provenance, dependency scanning |
| S-11 | Denial of service / resource exhaustion | VS Code adapter and PowerShell Core/Process.ps1 enforce a combined 1,000,000-character stdout/stderr capture budget. PowerShell bounds root-process termination and stream-drain waits, closes redirected readers when draining exceeds its deadline, and exposes processTerminationTimedOut / streamDrainTimedOut. The VS Code adapter creates a dedicated POSIX process group and sends SIGTERM followed by bounded SIGKILL escalation on timeout, cancellation or output overflow. On Windows it invokes taskkill.exe /T /F for the PowerShell host PID, falling back to child.kill() if taskkill cannot start. | Tests/Smoke.ps1 covers output floods, wall-clock timeout and descendant-inherited-handle regressions. VS Code integration test terminates a real descendant process and verifies the descendant cannot write its delayed marker after termination. It passed on Ubuntu and Windows, with 211/211 extension tests and zero failures in VS Code Extension CI run 50868640678 (commit 6a8028c); Monorepo CI run 50868640779 also passed. This is evidence for tested scenarios, not a hard containment guarantee: Windows Job Objects are not implemented; taskkill can race with process exit; detached POSIX descendants may survive. This is not a general CPU, memory, disk, process-count or hosted queue quota. Next: evaluate Windows Job Objects and broader resource quotas. |
| S-12 | Tenant isolation (future) | hosted multi-tenant system not implemented | isolation model, authorization and penetration tests |
| S-13 | Unverified marketing/security claims | docs mark incomplete capabilities | claim-review checklist before releases |
| S-14 | Optional Diagnostics integration could leak sensitive pipeline data or introduce an untrusted native dependency | Integration is not implemented; design is opt-in/no-op by default, allowlist-only, excludes source/output/secrets/paths and treats SDK as experimental. No Diagnostics binary is currently bundled. | Audit pinned upstream commit, ABI, event catalog, license, package provenance and failure isolation; add negative data-leak tests before enabling. |

## Security release gate (future execution)
- [ ] Threat model reviewed and updated.
- [ ] Untrusted code boundary identified.
- [ ] Isolation implementation independently tested.
- [ ] Credentials short-lived, least-privilege and isolated.
- [ ] Network, filesystem and resource policies enforced.
- [ ] Approval and policy checks are server-enforced, not UI-only.
- [ ] Logs/artifacts/outputs redacted and retention defined.
- [ ] Runner lifecycle, cancel, retry and cleanup tested.
- [ ] Incident response and vulnerability reporting process documented.
- [ ] Security review completed; no unsupported sandbox claims.

See also Docs/ENGINEERING_STANDARDS.md, Docs/QUALITY_GATE_POLICY.md and Docs/DIAGNOSTICS_INTEGRATION.md.
