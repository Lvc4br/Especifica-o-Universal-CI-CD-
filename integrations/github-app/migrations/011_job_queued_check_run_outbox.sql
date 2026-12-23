-- Initial GitHub Check Run creation is part of durable job acceptance.
-- Existing jobs are intentionally not backfilled: only new webhook deliveries
-- should create this queued lifecycle event.
ALTER TABLE uci_cd_check_run_outbox
  DROP CONSTRAINT IF EXISTS uci_cd_check_run_outbox_event_type_check;

ALTER TABLE uci_cd_check_run_outbox
  ADD CONSTRAINT uci_cd_check_run_outbox_event_type_check
  CHECK (event_type IN ('job_queued', 'lease_expired', 'quality_gate_terminal'));
