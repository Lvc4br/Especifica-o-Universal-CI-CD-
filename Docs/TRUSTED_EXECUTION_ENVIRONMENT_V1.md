# Trusted Execution Environment v1

Planned follow-up to the opt-in local execution command.

The host must pass only explicitly allowlisted, non-secret environment keys. Workflow documents never supply environment values. The approval preview displays every key name; secrets and credential-like keys remain denied.

Executable mappings may optionally define a host-owned prefix argument vector. This supports interpreter-based tools such as Windows npm without invoking a shell; prefix arguments are added to the request before approval so the preview remains exact.