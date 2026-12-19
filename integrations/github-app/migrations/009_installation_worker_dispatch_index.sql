-- Supports installation-scoped queue claims and expired-lease recovery.
-- Active repository links are already indexed for repository lookup; this
-- additional index makes the installation + repository predicate efficient.
CREATE INDEX IF NOT EXISTS uci_cd_installation_repositories_worker_dispatch_idx
  ON uci_cd_installation_repositories (installation_id, lower(repository_full_name))
  WHERE active = TRUE;
