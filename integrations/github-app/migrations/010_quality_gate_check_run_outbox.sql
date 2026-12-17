-- Allow terminal trusted Quality Gate artifacts to enter the Check Run outbox
-- in the same transaction that stores the artifact and completes the worker lease.
ALTER TABLE uci_cd_check_run_outbox
  DROP CONSTRAINT IF EXISTS uci_cd_check_run_outbox_event_type_check;

ALTER TABLE uci_cd_check_run_outbox
  ADD CONSTRAINT uci_cd_check_run_outbox_event_type_check
  CHECK (event_type IN ('lease_expired', 'quality_gate_terminal'));

-- Backfill terminal artifacts committed before this migration so upgrades do
-- not strand already-completed jobs without a Check Run publication intent.
INSERT INTO uci_cd_check_run_outbox
  (job_id, event_type, payload, created_at, available_at)
SELECT artifact.job_id,
       'quality_gate_terminal',
       jsonb_build_object(
         'workerId', artifact.lease_owner,
         'leaseGeneration', artifact.lease_generation
       ),
       clock_timestamp(),
       clock_timestamp()
FROM uci_cd_quality_gate_artifacts AS artifact
INNER JOIN uci_cd_jobs AS job ON job.id = artifact.job_id
WHERE job.state = artifact.terminal_state
ON CONFLICT (job_id, event_type) DO NOTHING;
