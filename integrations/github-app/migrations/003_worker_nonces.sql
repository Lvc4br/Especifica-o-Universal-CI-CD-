-- Durable worker request replay protection.
-- The composite primary key makes nonce consumption unique across app instances.
CREATE TABLE IF NOT EXISTS uci_cd_worker_nonces (
  worker_id TEXT NOT NULL CHECK (worker_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  nonce TEXT NOT NULL CHECK (nonce ~ '^[A-Fa-f0-9]{32,128}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (worker_id, nonce)
);

CREATE INDEX IF NOT EXISTS uci_cd_worker_nonces_expiry_idx
  ON uci_cd_worker_nonces (expires_at);
