-- Application-owned model. Everything here is derived from schema "source"
-- and can be rebuilt from it, except human decisions and AI artefacts.
--
-- Temporal conventions used across tables:
--   effective_* / valid_* : when the fact applies in the business timeline (competence)
--   recorded_at           : when this system learned the fact
--   superseded_at         : when this system stopped considering the row current
-- A row is "current as known at T" when recorded_at <= T AND (superseded_at IS NULL OR superseded_at > T).

CREATE SCHEMA IF NOT EXISTS core;

CREATE OR REPLACE FUNCTION core.forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% blocked)', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE core.users (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email          VARCHAR(200) NOT NULL UNIQUE,
  display_name   VARCHAR(200) NOT NULL,
  password_hash  TEXT         NOT NULL,
  role           VARCHAR(20)  NOT NULL CHECK (role IN ('AUDITOR', 'LEGAL_REVIEWER', 'VIEWER')),
  regional_code  VARCHAR(20)  NOT NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE core.ingestion_runs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  status       VARCHAR(20) NOT NULL CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  stats        JSONB       NOT NULL DEFAULT '{}'::jsonb,
  error        TEXT
);

CREATE TABLE core.contracts (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_code             VARCHAR(30)    NOT NULL UNIQUE,
  category_code           VARCHAR(40)    NOT NULL,
  regional_code           VARCHAR(20)    NOT NULL,
  start_date              DATE           NOT NULL,
  original_end_date       DATE           NOT NULL,
  initial_ceiling         NUMERIC(18, 2) NOT NULL CHECK (initial_ceiling >= 0),
  source_reported_balance NUMERIC(18, 2),
  created_at              TIMESTAMPTZ    NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ    NOT NULL DEFAULT now(),
  CHECK (original_end_date >= start_date)
);
CREATE INDEX contracts_regional_idx ON core.contracts (regional_code, category_code);

-- Every distinct version of the master row ever observed. The upstream table
-- overwrites dt_prorrogacao_fim and the amendment columns, so this is the only
-- place where that history survives.
CREATE TABLE core.contract_snapshots (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id       UUID        NOT NULL REFERENCES core.contracts (id),
  ingestion_run_id  UUID        NOT NULL REFERENCES core.ingestion_runs (id),
  payload           JSONB       NOT NULL,
  payload_hash      CHAR(64)    NOT NULL,
  recorded_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (contract_id, payload_hash)
);

CREATE TABLE core.legal_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id     UUID           NOT NULL REFERENCES core.contracts (id),
  event_type      VARCHAR(30)    NOT NULL CHECK (event_type IN
                    ('FINANCIAL_AMENDMENT', 'TERM_EXTENSION', 'SUSPENSION', 'EARLY_TERMINATION')),
  effective_from  DATE           NOT NULL,
  effective_to    DATE,
  new_end_date    DATE,
  amount          NUMERIC(18, 2),
  origin          VARCHAR(30)    NOT NULL CHECK (origin IN ('SOURCE_MASTER', 'APPROVED_EXTRACTION')),
  slot            VARCHAR(120)   NOT NULL,
  source_ref      TEXT           NOT NULL,
  evidence_quote  TEXT,
  extraction_id   UUID,
  recorded_at     TIMESTAMPTZ    NOT NULL DEFAULT now(),
  superseded_at   TIMESTAMPTZ,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (event_type <> 'SUSPENSION' OR effective_to IS NOT NULL),
  CHECK (event_type <> 'TERM_EXTENSION' OR new_end_date IS NOT NULL),
  CHECK (event_type <> 'FINANCIAL_AMENDMENT' OR amount IS NOT NULL)
);
-- One current event per slot; concurrent ingestions cannot both "win".
CREATE UNIQUE INDEX legal_events_current_slot_uq
  ON core.legal_events (contract_id, slot) WHERE superseded_at IS NULL;
CREATE INDEX legal_events_contract_idx ON core.legal_events (contract_id, effective_from);

CREATE TABLE core.price_entries (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id        UUID           NOT NULL REFERENCES core.contracts (id),
  source_seq         BIGINT         NOT NULL,
  row_hash           CHAR(64)       NOT NULL,
  service_item_code  VARCHAR(30)    NOT NULL,
  unit_price         NUMERIC(18, 6) NOT NULL CHECK (unit_price >= 0),
  valid_from         DATE           NOT NULL,
  valid_to           DATE,
  amendment_number   INTEGER,
  recorded_at        TIMESTAMPTZ    NOT NULL DEFAULT now(),
  superseded_at      TIMESTAMPTZ,
  UNIQUE (source_seq, row_hash)
);
CREATE UNIQUE INDEX price_entries_current_uq ON core.price_entries (source_seq) WHERE superseded_at IS NULL;
CREATE INDEX price_entries_lookup_idx
  ON core.price_entries (contract_id, service_item_code, valid_from DESC);

CREATE TABLE core.measurements (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id        UUID           NOT NULL REFERENCES core.contracts (id),
  source_bulletin_id VARCHAR(30)    NOT NULL,
  row_hash           CHAR(64)       NOT NULL,
  service_item_code  VARCHAR(30)    NOT NULL,
  execution_date     DATE           NOT NULL,
  approval_date      DATE,
  quantity           NUMERIC(18, 6) NOT NULL CHECK (quantity >= 0),
  sla_pct            NUMERIC(5, 2)  CHECK (sla_pct BETWEEN 0 AND 100),
  recorded_at        TIMESTAMPTZ    NOT NULL DEFAULT now(),
  superseded_at      TIMESTAMPTZ,
  UNIQUE (source_bulletin_id, row_hash)
);
CREATE UNIQUE INDEX measurements_current_uq ON core.measurements (source_bulletin_id) WHERE superseded_at IS NULL;
CREATE INDEX measurements_contract_idx ON core.measurements (contract_id, execution_date);

-- SAP lines have no key upstream. Identity = content fingerprint + occurrence
-- ordinal among identical lines of the same MIRO document, never nr_doc_miro alone.
CREATE TABLE core.invoice_movements (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id          UUID           NOT NULL REFERENCES core.contracts (id),
  miro_document        VARCHAR(20)    NOT NULL,
  line_fingerprint     CHAR(64)       NOT NULL,
  occurrence           INTEGER        NOT NULL CHECK (occurrence >= 1),
  movement_type        VARCHAR(10)    NOT NULL CHECK (movement_type IN ('INVOICE', 'REVERSAL')),
  bulletin_ref         VARCHAR(30),
  issue_date           DATE           NOT NULL,
  quantity             NUMERIC(18, 6) NOT NULL,
  charged_unit_price   NUMERIC(18, 6) NOT NULL,
  source_total_amount  NUMERIC(18, 2) NOT NULL CHECK (source_total_amount >= 0),
  signed_amount        NUMERIC(18, 2) NOT NULL,
  recorded_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),
  UNIQUE (contract_id, miro_document, line_fingerprint, occurrence),
  CHECK ((movement_type = 'INVOICE' AND signed_amount = source_total_amount)
      OR (movement_type = 'REVERSAL' AND signed_amount = -source_total_amount))
);
CREATE INDEX invoice_movements_bulletin_idx ON core.invoice_movements (contract_id, bulletin_ref);

CREATE TABLE core.ledger_entries (
  id                   BIGSERIAL PRIMARY KEY,
  contract_id          UUID           NOT NULL REFERENCES core.contracts (id),
  invoice_movement_id  UUID           NOT NULL UNIQUE REFERENCES core.invoice_movements (id),
  amount               NUMERIC(18, 2) NOT NULL,
  balance_after        NUMERIC(18, 2) NOT NULL,
  posted_at            TIMESTAMPTZ    NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_contract_idx ON core.ledger_entries (contract_id, id);
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON core.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION core.forbid_mutation();

-- Serialisation point per contract (SELECT ... FOR UPDATE) and cached running total.
CREATE TABLE core.contract_balances (
  contract_id      UUID PRIMARY KEY REFERENCES core.contracts (id),
  consumed_amount  NUMERIC(18, 2) NOT NULL DEFAULT 0,
  entry_count      INTEGER        NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ    NOT NULL DEFAULT now()
);

CREATE TABLE core.audit_runs (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id        UUID        NOT NULL REFERENCES core.contracts (id),
  ruleset_version    VARCHAR(40) NOT NULL,
  triggered_by       VARCHAR(100) NOT NULL,
  started_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at        TIMESTAMPTZ,
  findings_created   INTEGER     NOT NULL DEFAULT 0,
  findings_unchanged INTEGER     NOT NULL DEFAULT 0,
  findings_resolved  INTEGER     NOT NULL DEFAULT 0
);

CREATE TABLE core.audit_findings (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id        UUID           NOT NULL REFERENCES core.contracts (id),
  audit_run_id       UUID           NOT NULL REFERENCES core.audit_runs (id),
  finding_key        VARCHAR(200)   NOT NULL,
  rule_code          VARCHAR(60)    NOT NULL,
  severity           VARCHAR(10)    NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
  subject_type       VARCHAR(30)    NOT NULL,
  subject_ref        VARCHAR(200)   NOT NULL,
  competence_date    DATE,
  expected_amount    NUMERIC(18, 2),
  charged_amount     NUMERIC(18, 2),
  difference_amount  NUMERIC(18, 2),
  result_hash        CHAR(64)       NOT NULL,
  reason             TEXT           NOT NULL,
  calculation        JSONB          NOT NULL,
  evidence           JSONB          NOT NULL,
  contract_version   JSONB          NOT NULL,
  status             VARCHAR(20)    NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CONFIRMED', 'DISMISSED')),
  created_at         TIMESTAMPTZ    NOT NULL DEFAULT now(),
  superseded_at      TIMESTAMPTZ,
  superseded_by      UUID REFERENCES core.audit_findings (id)
);
CREATE UNIQUE INDEX audit_findings_current_uq
  ON core.audit_findings (contract_id, finding_key) WHERE superseded_at IS NULL;
CREATE INDEX audit_findings_open_idx ON core.audit_findings (contract_id, status) WHERE superseded_at IS NULL;
CREATE INDEX audit_findings_rule_idx ON core.audit_findings (rule_code, severity) WHERE superseded_at IS NULL;

CREATE TABLE core.finding_decisions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  finding_id   UUID         NOT NULL UNIQUE REFERENCES core.audit_findings (id),
  decision     VARCHAR(10)  NOT NULL CHECK (decision IN ('CONFIRM', 'DISMISS')),
  reason_code  VARCHAR(40),
  comment      TEXT,
  decided_by   UUID         NOT NULL REFERENCES core.users (id),
  decided_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK (decision = 'CONFIRM' OR reason_code IS NOT NULL)
);
CREATE TRIGGER finding_decisions_append_only BEFORE UPDATE OR DELETE ON core.finding_decisions
  FOR EACH ROW EXECUTE FUNCTION core.forbid_mutation();

CREATE TABLE core.documents (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   UUID         NOT NULL REFERENCES core.contracts (id),
  source_kind   VARCHAR(20)  NOT NULL CHECK (source_kind IN ('GED', 'MASTER_NOTES')),
  source_ref    VARCHAR(60)  NOT NULL,
  doc_type      VARCHAR(40)  NOT NULL,
  file_name     VARCHAR(200) NOT NULL,
  content       TEXT         NOT NULL,
  content_hash  CHAR(64)     NOT NULL,
  uploaded_at   TIMESTAMPTZ,
  recorded_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (source_ref, content_hash)
);
CREATE INDEX documents_contract_idx ON core.documents (contract_id);

CREATE TABLE core.ai_extractions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id          UUID         NOT NULL REFERENCES core.documents (id),
  contract_id          UUID         NOT NULL REFERENCES core.contracts (id),
  content_hash         CHAR(64)     NOT NULL,
  prompt_version       VARCHAR(40)  NOT NULL,
  provider             VARCHAR(20)  NOT NULL,
  model                VARCHAR(60)  NOT NULL,
  status               VARCHAR(20)  NOT NULL CHECK (status IN
                         ('PROCESSING', 'PENDING_REVIEW', 'NO_CHANGES', 'APPROVED', 'REJECTED', 'FAILED')),
  proposals            JSONB        NOT NULL DEFAULT '[]'::jsonb,
  discarded_proposals  JSONB        NOT NULL DEFAULT '[]'::jsonb,
  injection_suspected  BOOLEAN      NOT NULL DEFAULT false,
  input_tokens         INTEGER,
  output_tokens        INTEGER,
  attempts             INTEGER      NOT NULL DEFAULT 0,
  latency_ms           INTEGER,
  error_message        TEXT,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT now(),
  completed_at         TIMESTAMPTZ
);
-- Dedup: the same content under the same prompt version is processed once,
-- unless the previous attempt failed.
CREATE UNIQUE INDEX ai_extractions_dedup_uq
  ON core.ai_extractions (contract_id, content_hash, prompt_version) WHERE status <> 'FAILED';
CREATE INDEX ai_extractions_contract_idx ON core.ai_extractions (contract_id, status);

CREATE TABLE core.extraction_reviews (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  extraction_id       UUID        NOT NULL UNIQUE REFERENCES core.ai_extractions (id),
  decision            VARCHAR(10) NOT NULL CHECK (decision IN ('APPROVE', 'REJECT')),
  approved_indexes    INTEGER[]   NOT NULL DEFAULT '{}',
  comment             TEXT,
  reviewed_by         UUID        NOT NULL REFERENCES core.users (id),
  reviewed_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER extraction_reviews_append_only BEFORE UPDATE OR DELETE ON core.extraction_reviews
  FOR EACH ROW EXECUTE FUNCTION core.forbid_mutation();

CREATE TABLE core.ai_interactions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id     UUID        NOT NULL REFERENCES core.contracts (id),
  finding_id      UUID REFERENCES core.audit_findings (id),
  kind            VARCHAR(30) NOT NULL CHECK (kind IN ('QUESTION', 'NOTIFICATION_DRAFT')),
  prompt_version  VARCHAR(40) NOT NULL,
  provider        VARCHAR(20) NOT NULL,
  input_text      TEXT        NOT NULL,
  output_text     TEXT,
  status          VARCHAR(20) NOT NULL CHECK (status IN ('STREAMING', 'COMPLETED', 'FAILED')),
  input_tokens    INTEGER,
  output_tokens   INTEGER,
  requested_by    UUID        NOT NULL REFERENCES core.users (id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at    TIMESTAMPTZ
);
CREATE INDEX ai_interactions_contract_idx ON core.ai_interactions (contract_id, created_at DESC);

CREATE TABLE core.audit_log (
  id              BIGSERIAL PRIMARY KEY,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id        UUID,
  action          VARCHAR(60) NOT NULL,
  entity_type     VARCHAR(40) NOT NULL,
  entity_id       VARCHAR(100),
  correlation_id  VARCHAR(100),
  details         JSONB       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_entity_idx ON core.audit_log (entity_type, entity_id);
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON core.audit_log
  FOR EACH ROW EXECUTE FUNCTION core.forbid_mutation();
