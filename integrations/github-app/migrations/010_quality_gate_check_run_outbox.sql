-- Allow terminal trusted Quality Gate artifacts to enter the Check Run outbox
-- in the same transaction that stores the artifact and completes the worker lease.
ALTER TABLE uci_cd_check_run_outbox
  DROP CONSTRAINT IF EXISTS uci_cd_check_run_outbox_event_type_check;

ALTER TABLE uci_cd_check_run_outbox
  ADD CONSTRAINT uci_cd_check_run_outbox_event_type_check
  CHECK (event_type IN ('lease_expired', 'quality_gate_terminal'));
