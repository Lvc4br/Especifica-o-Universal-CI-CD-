# Friend beta testing — GitHub repository onboarding

**Status: not available for external beta yet.** This document defines the safe onboarding contract for the first multi-owner test. It is not an installation link or evidence of a deployed GitHub App.

## What a friend will do when the hosted beta is ready

1. Open the official GitHub App installation page supplied by the maintainer.
2. Review the requested permissions and event subscriptions before installing.
3. Choose **Only select repositories** and select a disposable test repository first.
4. Confirm the installation in GitHub. The app must not ask for organization-wide access when a single repository is sufficient.
5. Open a test pull request against that repository.
6. Review the resulting Check Run and report any incorrect finding or missing diagnostic.

A friend must be able to uninstall the app or remove an individual repository at any time. Repository removal and installation deletion must stop future processing for that installation/repository. A revoked or suspended installation must never be treated as authorization to access source code.

## Permission policy

The current passive ingress milestone needs repository metadata (GitHub's default read-only permission) and Pull requests: read, with the `pull_request` event. Installation and installation-repositories events are used to maintain the repository registry.

Do not request `Checks: write`, `Contents: write`, `Actions: write`, Administration, or other write permissions for the current milestone. Check Run publication must remain disabled until its dedicated permission review and explicit maintainer approval.

The app must never request broad access merely to discover repositories. It only processes repositories explicitly selected in the installation.

## What is implemented versus what is still blocked

- The Probot handler layer can record verified installation/repository events.
- The PostgreSQL registry tracks active repository-to-installation associations and fails closed for missing or ambiguous associations. PR ingress verifies the exact installation ID + repository ID + full name before enqueueing; delayed PR deliveries cannot reactivate removed repositories.
- Repository removal/uninstallation atomically deactivates the link, cancels queued/running jobs for that repository, and revokes unconsumed execution grants. Running workers lose their lease at the next heartbeat and must terminate their sandbox.
- Worker dispatch is scoped to an explicit installation ID and only claims jobs with one active registry link belonging to that installation.
- The orchestration layer can persist verified pull-request deliveries and enqueue jobs.
- Worker dispatch, one-use execution grants, heartbeat transports, sandbox adapters, and Check Run publication components exist as composable modules.
- The hosted Probot process, database/migrations, installation token minting, worker deployment, immutable runner image, real sandbox execution, and full PR-to-Check-Run end-to-end proof are not yet established as a live service.

Therefore, do not invite friends to install an app or promise automated analysis until a real hosted beta has passed the release gates below.

## Required beta acceptance gates

- [ ] A registered GitHub App has a verified webhook endpoint and secret-managed credentials.
- [ ] A friend can install it on one selected test repository without granting unrelated access.
- [ ] Installation created/added/removed/deleted/suspend events update or revoke the durable registry correctly; unsuspend alone never restores repository authorization.
- [ ] A PR opened or synchronized by that friend is associated with the correct installation, repository ID, PR number, and exact head SHA.
- [ ] A repository removed from the installation cannot be resolved for token minting or source checkout.
- [ ] A private repository cannot be read without a valid installation-scoped token.
- [ ] Source is checked out by immutable commit identity and is never executed in the webhook process.
- [ ] The worker consumes a single-use grant and runs only in an ephemeral, deny-network sandbox with bounded resources.
- [ ] Cancellation, timeout, lease loss, superseded PR heads, and cleanup failures are tested.
- [ ] A terminal result is published to the correct PR head only after the Checks permission review and explicit approval.
- [ ] A second owner can install the app independently without sharing credentials or seeing another owner's repositories.
- [ ] Uninstalling or suspending the app, or removing a repository, prevents subsequent access and processing; unsuspend requires trusted repository-selection reconciliation.

## Test sequence

Start with a maintainer-owned disposable public repository, then a maintainer-owned private repository, then one friend-owned disposable repository. Do not begin with production repositories, repositories containing secrets, or organization-wide installations.

Record evidence for each run: installation ID (non-secret identifier), repository ID/full name, PR number, head SHA, delivery ID, job ID, lease generation, execution ID, artifact identity, Check Run ID, and cleanup outcome. Never record access tokens, private keys, HMAC secrets, webhook secrets, or raw credentials.

## Release rule

The beta is not ready merely because unit tests pass or the GitHub App can receive a webhook. External testing starts only after the hosted service and the complete real GitHub PR → webhook → durable job → isolated execution → Quality Gate → Check Run flow have been demonstrated and reviewed.
