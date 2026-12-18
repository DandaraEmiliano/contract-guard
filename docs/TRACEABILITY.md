# Matriz de rastreabilidade

Relaciono cada requisito do PDF (e as regras implícitas que identifiquei nas tabelas de origem) à implementação e aos testes que o comprovam. Caminhos relativos a `apps/api` quando não indicado. Testes: `U` = unitário (`src/**/*.spec.ts`), `I` = integração com PostgreSQL (`test/*.int-spec.ts`), `E` = e2e HTTP (`test/*.e2e-spec.ts`).

## Regras de negócio e características da origem

| # | Requisito / regra | Implementação | Testes |
|---|---|---|---|
| R1 | Tabelas de origem imutáveis | `db/migrations/001_source_schema.sql`; a ingestão só faz `SELECT` em `source.*` | I `consolidates the source tables without touching them` |
| R2 | Datas `DD/MM/YYYY` no mestre | `shared/dates.ts` `parseBrDate` (valida dia real) | U `parses upstream DD/MM/YYYY`, `rejects invalid master date`; I `rejects malformed rows without aborting the run` |
| R3 | Aditivos em colunas fixas | `ingestion.service.ts` `amendmentFromColumn` + slots `MASTER:ADDITIVE_*` | I `audits every seeded scenario` (teto CT-1001 = 550.000) |
| R4 | `dt_prorrogacao_fim` sobrescrita | `contract_snapshots` + slot `MASTER:EXTENSION` com supersessão | I `converts DD/MM/YYYY dates and turns the overwritten extension column into an event`, `reconstructs the contract as known at a past instant` |
| R5 | `vl_saldo_calculado` só inicial | Exposto como `sourceReportedBalance`; saldo real vem do ledger | I `never double-posts…` (saldo = soma do ledger) |
| R6 | Suspensão e data de corte só em `ds_obs_juridica`/GED | Documento `MASTER_NOTES` + extração IA + revisão | E `AI proposals never change the contract until a human approves…`, `early termination approved by a human…` |
| R7 | LPU sem FK, `dt_fim_vigencia` NULL, vigências sobrepostas | `contracts/domain/price-resolver.ts` (precedência total) | U `resolveUnitPrice` (5 casos), `finds the pre-adjustment price even when upstream closed its window` |
| R8 | Competência ≠ data de aprovação | `measurements.execution_date` usada em todas as resoluções | U `runs category-specific rules only for their category` |
| R9 | SLA bruto, meta 98%, deflator não definido | `audit/engine/categories/sla-policies.ts` + packs | U `detects a missing deflator`, `accepts a correctly deflated amount`, `uses the category pack policy` |
| R10 | Vários lançamentos no mesmo MIRO; MIRO não é chave | `invoice_movements` UNIQUE (contrato, MIRO, fingerprint, ocorrência) | I `keeps identical SAP lines under one MIRO as distinct movements…`; U `keeps identical lines… flags overbilling` |
| R11 | Fatura sem boletim | Regra `UNREFERENCED_INVOICE`; reconciliação no reprocessamento | U `reports invoices without bulletin…`; I `resolves findings when late data arrives` |
| R12 | Estorno em valor absoluto | `signed_amount` negativo + `CHECK` no banco | I `keeps identical SAP lines…` (−1000.00); U `nets reversals…` |
| R13 | GED sem hash | `documents.content_hash` (sha256) + dedup de extração | E `deduplicates by content hash + prompt version, also under parallel calls` |
| R14 | Reajuste parcial e retroativo | `UnitPriceRule` → `RETROACTIVE_ADJUSTMENT_PENDING` | U `flags billing at the pre-adjustment price…`; I `applies a retroactive adjustment published later…` |
| R15 | Prorrogação sem acréscimo de verba | `contract-state.ts` (prazo ≠ teto) + `CeilingRule` | U `extends the term without changing the ceiling`, `flags ceiling exhaustion…` |
| R16 | Suspensão temporária | `TermValidityRule` → `EXECUTION_DURING_SUSPENSION` | U `marks executions inside a suspension window`, `flags execution during suspension…` |
| R17 | Encerramento antecipado + residual | `TermValidityRule` → `EXECUTION_AFTER_TERMINATION` | U `accepts residual billing after the cutoff…`; E `early termination approved by a human…` |
| R18 | Controle de saldo consistente | `ledger.service.ts` (lock `FOR UPDATE`), `contract_balances` | I `never double-posts under concurrent ingestion runs`, `protects the ledger against updates and deletes` |
| R19 | Concorrência sob chamadas paralelas | Locks por contrato + advisory lock + UNIQUE | I `reprocesses deterministically… even in parallel`, `runs ingestion and audits… concurrently`; E `deduplicates… parallel calls` |
| R20 | Reprocessamento sem duplicidade | `audit.service.ts` (`result_hash`, supersessão) | I `reprocesses deterministically…`; E `keeps decisions on the version decided…` |
| R21 | Precisão monetária | `shared/money.ts` (decimal.js HALF_UP), `NUMERIC` | U `money` (3 casos), `rounds half-up to 2 decimals only at the end` |

## Diretrizes de arquitetura e entregáveis

| # | Requisito | Implementação | Testes / evidência |
|---|---|---|---|
| A1 | Cálculo 100% determinístico, sem IA | `audit/engine/*` puro; IA não acessa o motor | U `is deterministic: same input, identical output…` |
| A2 | Memória de cálculo, evidência, regra e versão contratual | `FindingDraft.calculation/evidence/contractVersion` | U `flags billing at the pre-adjustment price…` (memória); cockpit `/findings/[id]` |
| A3 | Regras gerais × por categoria, sem reescrever o núcleo | `CategoryRuleRegistry` + `CategoryRulePack` | U `accepts new categories without changing the engine` |
| A4 | Extração incremental Gemini (real ou mock via `.env`) | `ai/providers/*`, `modules.ts` `createLlmProvider`, `extractAllPending` | U `MockLlmProvider`; E fluxo completo |
| A5 | Schema validado, citação, injection | `ai/extraction-validator.ts`, `prompts.ts` | U `validateExtraction` (9 casos), `prompt injection defences`; E `documents with prompt-injection text…` |
| A6 | Resiliência: timeout, retry, backoff, respostas inválidas | `ai/resilience.ts` | U `withRetry` (4 casos); E `Gemini failures` (4 casos) |
| A7 | Aprovação humana antes de impactar o sistema | `ExtractionService.review` + `extraction_reviews` (append-only) | E `AI proposals never change the contract until a human approves…` |
| A8 | Indisponibilidade da IA não afeta dados financeiros | `/health` só depende do DB; SSE com evento de erro | E `marks the extraction FAILED… keeps financial data available`, `returns an error event…`, `serves deterministic data immediately…` |
| A9 | Controle de tokens/custo | Limite de entrada por extração, teto de contexto no Q&A, limite por usuário/hora | E `enforces the per-user hourly AI budget…` |
| B1 | BFF com RBAC e isolamento estrito entre Regionais | `auth/guards.ts`, filtro de Regional em todas as queries (404) | E `Regional isolation` (13 rotas), `RBAC` (2 casos), `forged Regional claim` |
| B2 | `/contracts/:id/ask` | `ContractsController.ask` (SSE) | E `streams Q&A tokens over SSE…` |
| B3 | Linha do tempo jurídica consolidada | `ContractsService.timeline` | E `reconstructs state as known before a human approval` |
| B4 | Fluxo de decisão humana + feedback estruturado | `FindingsService.decide`, `DISMISS_REASONS` | E `confirms once, refuses double decisions…` |
| B5 | Cockpit: timeline destacando a versão, workspace lado a lado, streaming de 5–6 s sem bloquear | `apps/web/src/app/(app)/*`, `components/ai-*.tsx` | Verificação em Chrome headless (README) |
| B6 | Validação de input / IDOR | zod + `ParseUUIDPipe` | E `rejects malformed ids, dates and payloads with 400…` |
| D1 | ARCHITECTURE.md ≤ 3 páginas, DECISIONS.md ≤ 2 páginas | Raiz do repositório | Conferido em PDF A4 de 11 pt |
| D2 | PROMPTS.md | Raiz | — |
| D3 | CI, Docker, migrations, seeds, docs de API | `.github/workflows/ci.yml`, `Dockerfile`, `docker-compose.yml`, `db/`, `/docs` + `docs/openapi.json` | CI no GitHub Actions, incluindo o smoke test do compose (`scripts/compose-smoke.sh`) |
