# VS Code Trusted Local Execution Command v1

Status: **planned opt-in integration; not registered until the implementation and CI pass**.

Execution must remain disabled by default. The command will read only global user/administrator configuration for the enable flag, adapter allowlist, and absolute executable path map. Workspace settings, workflow JSON, webviews, and GitHub webhooks cannot grant trust.

The command will load the adapter catalog from the installed extension package, require exact catalog command/argument matching, show the complete approval preview, and invoke the host execution coordinator only after an explicit modal confirmation.

No remote GitHub PR code will be executed. Local process execution is not a sandbox; untrusted project code requires OS-level isolation.