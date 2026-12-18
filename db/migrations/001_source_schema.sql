-- Replica of the five upstream tables (ERP/SAP, field measurement and GED).
-- Columns, types and quirks are reproduced on purpose: text dates, fixed
-- amendment columns, no foreign keys, no primary key on SAP movements.
-- The application role only reads from this schema.

CREATE SCHEMA IF NOT EXISTS source;

CREATE TABLE source.tb_contratos_mestre (
  cd_contrato         VARCHAR(30) PRIMARY KEY,
  cd_categoria        VARCHAR(40)    NOT NULL,
  cd_regional         VARCHAR(20)    NOT NULL,
  dt_inicio_orig      VARCHAR(10)    NOT NULL,
  dt_fim_orig         VARCHAR(10)    NOT NULL,
  dt_prorrogacao_fim  VARCHAR(10),
  vl_teto_inicial     NUMERIC(18, 2) NOT NULL,
  vl_aditivo_1        NUMERIC(18, 2),
  vl_aditivo_2        NUMERIC(18, 2),
  vl_saldo_calculado  NUMERIC(18, 2),
  ds_obs_juridica     TEXT
);

CREATE TABLE source.tb_itens_lpu_origem (
  id_seq              BIGINT PRIMARY KEY,
  cd_contrato         VARCHAR(30)    NOT NULL,
  cd_item_servico     VARCHAR(30)    NOT NULL,
  vl_unitario         NUMERIC(18, 6) NOT NULL,
  dt_inicio_vigencia  DATE           NOT NULL,
  dt_fim_vigencia     DATE,
  nr_aditivo_origem   INTEGER
);

CREATE TABLE source.tb_medicoes_campo (
  id_boletim           VARCHAR(30) PRIMARY KEY,
  cd_contrato          VARCHAR(30)    NOT NULL,
  cd_item_servico      VARCHAR(30)    NOT NULL,
  dt_execucao_servico  DATE           NOT NULL,
  dt_aprovacao_campo   DATE,
  qtd_medida           NUMERIC(18, 6) NOT NULL,
  pct_sla_atingido     NUMERIC(5, 2)
);

CREATE TABLE source.tb_faturas_sap (
  nr_doc_miro          VARCHAR(20)    NOT NULL,
  cd_contrato          VARCHAR(30)    NOT NULL,
  id_boletim_ref       VARCHAR(30),
  tp_movimento         VARCHAR(10)    NOT NULL CHECK (tp_movimento IN ('FATURA', 'ESTORNO')),
  dt_emissao_nf        DATE           NOT NULL,
  qtd_faturada         NUMERIC(18, 6) NOT NULL,
  vl_unitario_cobrado  NUMERIC(18, 6) NOT NULL,
  vl_total_movimento   NUMERIC(18, 2) NOT NULL
);

CREATE TABLE source.tb_anexos_ged (
  id_anexo               VARCHAR(30) PRIMARY KEY,
  cd_contrato            VARCHAR(30)  NOT NULL,
  tp_documento           VARCHAR(40)  NOT NULL,
  nm_arquivo             VARCHAR(200) NOT NULL,
  dt_upload              TIMESTAMP    NOT NULL,
  conteudo_extraido_txt  TEXT
);
