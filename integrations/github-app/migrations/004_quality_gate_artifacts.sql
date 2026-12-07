-- Persist one trusted Quality Gate artifact per fenced job attempt.
-- The artifact and terminal job transition are committed in one transaction.
CREATE TABLE IF NOT EXISTS uci_cd_quality_gate_artifacts (
  job_id TEXT NOT NULL REFERENCES uci_cd_jobs(id) ON DELETE CASCADE,
  lease_generation BIGINT NOT NULL CHECK (lease_generation > 0),
  lease_owner TEXT NOT NULL,
  run_id CHAR(32) NOT NULL CHECK (run_id ~ '^[a-f0-9]{32}$'),
  terminal_state TEXT NOT NULL CHECK (terminal_state IN ('success', 'failure')),
  artifact_sha256 CHAR(64) NOT NULL CHECK (artifact_sha256 ~ '^[a-f0-9]{64}$'),
  artifact JSONB NOT NULL CHECK (jsonb_typeof(artifact) = 'object'),
  received_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (job_id, lease_generation),
  CONSTRAINT uci_cd_quality_gate_artifact_run_unique UNIQUE (job_id, run_id)
);

CREATE INDEX IF NOT EXISTS uci_cd_quality_gate_artifacts_received_idx
  ON uci_cd_quality_gate_artifacts (received_at DESC);
