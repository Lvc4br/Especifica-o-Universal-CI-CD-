-- Durable authorization records for signed worker execution grants.
-- Tokens are never stored; only their SHA-256 digest is persisted.
CREATE TABLE IF NOT EXISTS uci_cd_execution_grants (
  grant_id CHAR(32) PRIMARY KEY CHECK (grant_id ~ '^[a-f0-9]{32}$'),
  token_sha256 CHAR(64) NOT NULL UNIQUE CHECK (token_sha256 ~ '^[a-f0-9]{64}$'),
  job_id TEXT NOT NULL REFERENCES uci_cd_jobs(id) ON DELETE CASCADE,
  worker_id TEXT NOT NULL,
  repository TEXT NOT NULL,
  pull_request_number INTEGER NOT NULL CHECK (pull_request_number > 0),
  head_sha CHAR(40) NOT NULL CHECK (head_sha ~ '^[a-f0-9]{40}$'),
  lease_generation BIGINT NOT NULL CHECK (lease_generation > 0),
  key_id TEXT NOT NULL,
  policy_sha256 CHAR(64) NOT NULL CHECK (policy_sha256 ~ '^[a-f0-9]{64}$'),
  allowed_capabilities JSONB NOT NULL
    CHECK (jsonb_typeof(allowed_capabilities) = 'array'),
  issued_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > issued_at)
);

CREATE INDEX IF NOT EXISTS uci_cd_execution_grants_job_idx
  ON uci_cd_execution_grants (job_id, lease_generation);

CREATE INDEX IF NOT EXISTS uci_cd_execution_grants_expiry_idx
  ON uci_cd_execution_grants (expires_at)
  WHERE revoked_at IS NULL AND consumed_at IS NULL;
