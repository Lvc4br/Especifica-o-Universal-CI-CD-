-- Track successful terminal Check Run publication so a reconciler can
-- recover after a worker commits job completion but GitHub publication fails.
ALTER TABLE uci_cd_jobs
  ADD COLUMN IF NOT EXISTS check_run_published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS check_run_reconcile_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS check_run_reconcile_next_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS check_run_reconcile_last_error TEXT;

CREATE INDEX IF NOT EXISTS uci_cd_jobs_terminal_check_reconcile_idx
  ON uci_cd_jobs (check_run_reconcile_next_at, updated_at, id)
  WHERE state IN ('success', 'failure', 'cancelled')
    AND check_run_published_at IS NULL;
