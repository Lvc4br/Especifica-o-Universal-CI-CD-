-- Worker lease acquisition produces an in-progress Check Run intent.
ALTER TABLE uci_cd_check_run_outbox
  DROP CONSTRAINT IF EXISTS uci_cd_check_run_outbox_event_type_check;

ALTER TABLE uci_cd_check_run_outbox
  ADD CONSTRAINT uci_cd_check_run_outbox_event_type_check
  CHECK (event_type IN ('job_queued', 'job_running', 'lease_expired', 'quality_gate_terminal'));
