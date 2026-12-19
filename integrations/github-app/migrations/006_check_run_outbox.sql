-- Durable publication intent for operational terminal states.
-- The dispatcher writes this record in the same transaction that exhausts a job's lease.
CREATE TABLE IF NOT EXISTS uci_cd_check_run_outbox (
  id BIGSERIAL PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES uci_cd_jobs(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('lease_expired')),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  locked_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  last_error_code TEXT,
  CONSTRAINT uci_cd_check_run_outbox_job_event_unique UNIQUE (job_id, event_type)
);

CREATE INDEX IF NOT EXISTS uci_cd_check_run_outbox_pending_idx
  ON uci_cd_check_run_outbox (available_at, id)
  WHERE delivered_at IS NULL;
