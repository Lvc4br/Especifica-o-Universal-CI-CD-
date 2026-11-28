# VS Code native Activity Bar

The extension contributes a dedicated **Universal CI/CD** container to the VS Code Activity Bar while retaining the existing Explorer view for users who prefer that location.

## What is included

- Dedicated Activity Bar container with a monochrome theme-aware SVG icon.
- A native Tree View backed by the same dashboard provider as the Explorer entry.
- Refresh and dashboard actions in the view title.
- Activation when the Activity Bar view is opened.
- No custom webview is required to navigate the core workspace actions.

## Verify locally

From `integrations/vscode`:

```sh
npm ci
npm test
npm run package
```

Then install the generated VSIX in VS Code using **Extensions: Install from VSIX...**, reload the window, and verify:

1. The Universal CI/CD icon appears in the Activity Bar.
2. The Workspace tree opens and expands its Workspace, Analysis, Execution, and Reports groups.
3. The refresh action updates the tree.
4. The Explorer view remains available.
5. The extension works with both light and dark themes.

CI validates manifest contributions and source registration. A real VS Code Desktop smoke test is still required before calling this feature fully verified.
