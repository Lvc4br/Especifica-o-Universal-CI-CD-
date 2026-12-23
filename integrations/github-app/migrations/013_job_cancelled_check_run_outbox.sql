-- Durable GitHub Check Run completion for worker-confirmed cancellation.
ALTER TABLE uci_cd_check_run_outbox
  DROP CONSTRAINT IF EXISTS uci_cd_check_run_outbox_event_type_check;
ALTER TABLE uci_cd_check_run_outbox
  ADD CONSTRAINT uci_cd_check_run_outbox_event_type_check
  CHECK (event_type IN ('job_queued', 'job_running', 'job_cancelled', 'lease_expired', 'quality_gate_terminal'));
