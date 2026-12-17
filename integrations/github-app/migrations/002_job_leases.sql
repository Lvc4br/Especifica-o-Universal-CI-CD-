-- Add worker leases and fencing tokens to the durable job queue.
-- Existing unleased running jobs are returned to queued because no worker can
-- prove ownership after this migration.
ALTER TABLE uci_cd_jobs
  ADD COLUMN IF NOT EXISTS lease_owner TEXT,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lease_generation BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error_code TEXT;

UPDATE uci_cd_jobs
SET state = 'queued',
    updated_at = NOW()
WHERE state = 'running'
  AND (lease_owner IS NULL OR lease_expires_at IS NULL);

CREATE INDEX IF NOT EXISTS uci_cd_jobs_lease_recovery_idx
  ON uci_cd_jobs (lease_expires_at)
  WHERE state = 'running';

CREATE INDEX IF NOT EXISTS uci_cd_jobs_queue_attempt_idx
  ON uci_cd_jobs (created_at, attempt_count)
  WHERE state = 'queued';
