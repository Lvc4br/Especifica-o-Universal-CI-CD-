# VS Code Guided Experience — UX Specification

## Status
Partially implemented in PR #43 on `feat/vscode-guided-dashboard-implementation`. The persistent Activity Bar overview, native read-only planning entry point, dismissible/replayable onboarding, local onboarding persistence, optional advanced sections, and VS Code theme tokens have implementation work in progress. This document remains the acceptance specification; it does not claim the entire guided experience is complete.

### Implemented in this phase
- Persistent Activity Bar Webview overview; the editor-tab dashboard is now an optional alternative.
- Workspace-first landing copy and a single primary native-planning action.
- Four-step interactive tutorial (workspace context, local discovery, recommendation vs execution, user approval), with progress, Back/Next/Finish, dismiss and replay from the Command Palette.
- Local tutorial completion state via VS Code global state.
- Native planning results remain in the overview; detailed Output is opened only on request.
- Previous in-memory native plan is cleared when the active workspace changes.
- Legacy motor plan and advanced integrations moved into collapsible sections.
- Main colors use VS Code theme tokens.
- README updated to distinguish first-run use from optional engine integration.

### Still required before this specification can be considered complete
- Dedicated Project, Plan, Runs, Reports, and Settings navigation/sections.
- Explicit loading, empty, warning, error, and success states with actionable recovery.
- Accessible keyboard/focus/screen-reader validation in a real VS Code host.
- Structured plan detail and contextual approvals; no execution is enabled by this phase.
- Copyable terminal guidance for actual supported commands, without implying terminal use is required.
- Automated and manual tests for empty, unsupported, mixed, existing-CI, large, and offline workspaces.
- Responsive validation at narrow sidebar widths and high-contrast themes.

## Product objective
Make Universal CI/CD feel like one coherent VS Code product, not a collection of commands. A new user should understand what the extension detected, what they can do next, what is safe, and how to get help without reading external documentation first.

## Experience principles
1. **Workspace-first:** the primary surface is a persistent VS Code sidebar view. Users should not need to open a separate editor tab/window just to access core workflows.
2. **One obvious starting point:** first-run state presents a concise welcome, detected project summary, and one primary action: Analyze workspace.
3. **Progressive disclosure:** show simple explanations and recommended next actions first; keep technical details, raw evidence, logs, and advanced settings available on demand.
4. **Guided workflow:** organize the product into Discover → Review plan → Approve actions → Run → Results. Do not present unrelated commands as an undifferentiated list.
5. **Contextual safety:** distinguish read-only actions from actions that execute code, install tools, modify files, publish, or deploy. Explain the impact before requesting approval.
6. **No dead ends:** missing engine/toolchain, empty folders, unsupported projects, offline state, and existing CI must each have an actionable explanation and safe next step.
7. **Accessible and native:** follow VS Code theme tokens, keyboard navigation, screen-reader labels, focus states, compact layouts, and responsive webview behavior.

## Information architecture
- **Overview:** workspace identity, detection status, last analysis, primary next step, and concise health summary.
- **Project:** detected languages/frameworks, package manager, CI providers, evidence, confidence, and limitations.
- **Plan:** recommended stages grouped by quality, build/test, security, packaging, CI, and deployment. Each stage shows why it is suggested, evidence, prerequisites, risk, and approval state.
- **Runs:** execution history, progress, cancellation, logs, and clear success/failure explanations.
- **Reports:** diagnostics, export, and troubleshooting.
- **Settings:** optional advanced configuration. Basic discovery and planning must not require configuration.

## First-run tutorial
Provide an in-product, dismissible onboarding sequence:
1. Welcome and explain that local discovery is read-only.
2. Show the current workspace and detected technologies (or explain why none were detected).
3. Explain the difference between a recommendation and an executable action.
4. Show how to review a plan and where approvals appear.
5. Point to reports, help, and terminal/command-palette shortcuts.
Persist completion locally in VS Code global state; allow replay from Help. Do not transmit onboarding state.

## Command palette and integrated terminal
- Give every important action a discoverable, consistently named Command Palette command.
- Add a small **Terminal & shortcuts** help section listing exact VS Code commands and copyable command examples where a CLI command exists.
- Do not invent a CLI dependency or imply terminal commands are required for basic use.
- If the CLI is available, detect it and show the exact command/version; if unavailable, explain that the VS Code UI remains fully usable.
- Terminal commands that execute or modify anything must retain the same explicit approval and safety rules as UI actions.

## Dashboard and sidebar behavior
- Keep core navigation in the Activity Bar/Explorer view; dashboard content should render in the extension's existing view where practical.
- Avoid opening a new editor tab for routine actions. If a larger detail view must open as an editor, preserve navigation context and provide a clear Back/Overview action.
- Keep sidebar items task-oriented and short; move advanced or rarely used actions into contextual menus or command palette.
- Synchronize sidebar and dashboard state without requiring manual reopen/refresh.
- Empty, loading, success, warning, and error states must be designed explicitly.

## Visual and interaction quality
- Use a clear hierarchy, consistent spacing, restrained status colors, meaningful icons, readable typography, and concise microcopy.
- Prefer cards/sections with one primary action over long command lists.
- Never rely on color alone to communicate state.
- Explain technical terms inline; avoid exposing internal engine/adapter/UPS terminology to ordinary users.
- Show evidence and confidence without overwhelming the overview.
- Provide progress, cancellation, and actionable error recovery for long operations.

## Acceptance criteria
- A new user can identify the next safe action within 10 seconds of opening a supported workspace.
- Core discovery and planning are usable from the persistent sidebar without opening a separate window/editor.
- First-run guidance can be replayed and dismissed.
- Every primary workflow is discoverable through the Command Palette.
- Terminal guidance is available in-product, accurate, copyable, and clearly optional when the UI supports the task.
- Existing CI is surfaced and preserved; recommendations do not silently overwrite it.
- No command, script, build, test, install, file mutation, publish, or deploy runs without the appropriate contextual approval.
- The UI clearly distinguishes detected, planned, review-required, approved, running, succeeded, failed, and blocked states.
- Keyboard-only and screen-reader users can complete the core read-only workflow.
- The extension remains functional when the engine or optional toolchains are absent.

## Delivery strategy
Implement incrementally:
1. Rework the current sidebar into an Overview-first experience while preserving existing safe commands.
2. Add first-run tutorial and replay entry.
3. Add structured plan details and contextual approvals.
4. Add terminal/Command Palette help and copyable examples.
5. Add run history and diagnostics UX polish.
6. Validate with empty, Node.js, Python, mixed-language, existing-CI, unsupported, large, and offline workspaces.

This phase must not merge or replace the existing native planning behavior. The current read-only plan remains the baseline contract.
