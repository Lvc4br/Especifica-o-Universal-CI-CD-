CREATE TABLE IF NOT EXISTS uci_cd_installation_repositories (
  installation_id BIGINT NOT NULL CHECK (installation_id > 0),
  repository_id BIGINT NOT NULL CHECK (repository_id > 0),
  repository_full_name TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (installation_id, repository_id),
  CHECK (repository_full_name ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')
);

CREATE INDEX IF NOT EXISTS uci_cd_installation_repositories_lookup_idx
  ON uci_cd_installation_repositories (lower(repository_full_name), updated_at DESC)
  WHERE active = TRUE;
