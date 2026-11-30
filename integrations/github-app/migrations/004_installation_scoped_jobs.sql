-- Persist the GitHub App installation and repository numeric identity
-- from the verified webhook so workers cannot resolve credentials by name.
ALTER TABLE uci_cd_jobs
  ADD COLUMN IF NOT EXISTS installation_id BIGINT,
  ADD COLUMN IF NOT EXISTS repository_id BIGINT;

ALTER TABLE uci_cd_jobs
  DROP CONSTRAINT IF EXISTS uci_cd_jobs_installation_id_positive,
  DROP CONSTRAINT IF EXISTS uci_cd_jobs_repository_id_positive,
  ADD CONSTRAINT uci_cd_jobs_installation_id_positive
    CHECK (installation_id IS NULL OR installation_id > 0),
  ADD CONSTRAINT uci_cd_jobs_repository_id_positive
    CHECK (repository_id IS NULL OR repository_id > 0);

ALTER TABLE uci_cd_jobs
  DROP CONSTRAINT IF EXISTS uci_cd_jobs_pr_head_unique;

ALTER TABLE uci_cd_jobs
  DROP CONSTRAINT IF EXISTS uci_cd_jobs_installation_pr_head_unique;

ALTER TABLE uci_cd_jobs
  ADD CONSTRAINT uci_cd_jobs_installation_pr_head_unique
  UNIQUE (installation_id, repository_id, pull_request_number, head_sha);

CREATE INDEX IF NOT EXISTS uci_cd_jobs_installation_queue_idx
  ON uci_cd_jobs (installation_id, created_at)
  WHERE state = 'queued';

-- Legacy queued/running rows have no trustworthy installation scope. Fence
-- them off instead of guessing which installation owns the repository.
UPDATE uci_cd_jobs
SET state = 'failure',
    lease_owner = NULL,
    lease_expires_at = NULL,
    last_error_code = 'installation_identity_missing',
    updated_at = NOW()
WHERE state IN ('queued', 'running')
  AND (installation_id IS NULL OR repository_id IS NULL);
