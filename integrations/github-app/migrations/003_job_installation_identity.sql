-- Persist the GitHub App installation and repository identity used by each queued PR job.
ALTER TABLE uci_cd_jobs
  ADD COLUMN IF NOT EXISTS installation_id BIGINT,
  ADD COLUMN IF NOT EXISTS repository_id BIGINT;

ALTER TABLE uci_cd_jobs
  ADD CONSTRAINT uci_cd_jobs_installation_id_positive
    CHECK (installation_id IS NULL OR installation_id > 0),
  ADD CONSTRAINT uci_cd_jobs_repository_id_positive
    CHECK (repository_id IS NULL OR repository_id > 0);

CREATE INDEX IF NOT EXISTS uci_cd_jobs_installation_repository_idx
  ON uci_cd_jobs (installation_id, repository_id);
