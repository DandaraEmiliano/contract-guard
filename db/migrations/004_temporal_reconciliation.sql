-- A hash identifies content, not an occurrence of that content in history.
ALTER TABLE core.contract_snapshots DROP CONSTRAINT contract_snapshots_contract_id_payload_hash_key;
ALTER TABLE core.contract_snapshots ADD COLUMN observation_sequence BIGSERIAL;
CREATE INDEX contract_snapshots_asof_idx
  ON core.contract_snapshots (contract_id, recorded_at DESC, observation_sequence DESC);
ALTER TABLE core.price_entries DROP CONSTRAINT price_entries_source_seq_row_hash_key;
ALTER TABLE core.measurements DROP CONSTRAINT measurements_source_bulletin_id_row_hash_key;
-- The existing partial unique indexes still enforce one current row per source identity.

-- Explicit human reconciliation of a dated instrument with an undated master slot.
-- Retain both facts; the approved instrument takes precedence in the read model.
ALTER TABLE core.legal_events ADD COLUMN reconciles_master_slot VARCHAR(120);
ALTER TABLE core.legal_events ADD CONSTRAINT legal_events_reconciliation_check CHECK (
  reconciles_master_slot IS NULL OR (origin = 'APPROVED_EXTRACTION'
    AND ((event_type = 'FINANCIAL_AMENDMENT' AND reconciles_master_slot IN ('MASTER:ADDITIVE_1', 'MASTER:ADDITIVE_2'))
      OR (event_type = 'TERM_EXTENSION' AND reconciles_master_slot = 'MASTER:EXTENSION')))
);
CREATE UNIQUE INDEX legal_events_reconciled_slot_uq
  ON core.legal_events (contract_id, reconciles_master_slot)
  WHERE superseded_at IS NULL AND reconciles_master_slot IS NOT NULL;

CREATE INDEX ai_interactions_user_hour_idx ON core.ai_interactions (requested_by, created_at DESC);
