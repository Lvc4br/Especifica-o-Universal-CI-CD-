-- Fenced claims let abandoned deliveries be reclaimed without allowing a stale
-- publisher to acknowledge or reschedule a newer worker's claim.
ALTER TABLE uci_cd_check_run_outbox
  ADD COLUMN IF NOT EXISTS claim_token UUID,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS uci_cd_check_run_outbox_reclaim_idx
  ON uci_cd_check_run_outbox (locked_until, available_at, id)
  WHERE delivered_at IS NULL;
