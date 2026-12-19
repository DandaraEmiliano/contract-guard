# Arquitetura — Contract Guard

## 1. Visão geral

Estruturei a solução como um **monólito modular em NestJS** atrás de um cockpit **Next.js (App Router)**, com **PostgreSQL** como fonte de verdade e **Vertex AI/Gemini** isolado num módulo que só produz *propostas*. Minha principal preocupação foi separar **dado de origem** (imutável), **cálculo** (determinístico) e **interpretação** (IA, sempre sujeita a revisão humana).

As dependências entre módulos têm sentido único (`ingestion/contracts → ledger`, `audit → contracts`, `ai → audit`), com o BFF HTTP por cima. O motor (`audit/engine`) é código puro: sem I/O, sem relógio, sem IA.

## 2. Topologia GCP (referência de produção)

```mermaid
flowchart LR
  U[Auditor / Jurídico] -->|HTTPS + IAP| WEB[Cloud Run: web Next.js]
  WEB -->|JWT em cookie httpOnly, rede interna| API[Cloud Run: api NestJS]
  SCH[Cloud Scheduler] --> JOB[Cloud Run Job: pipeline]
  JOB --> SQL[(Cloud SQL PostgreSQL HA)]
  API --> SQL
  SRC[(ERP/SAP, Medição, GED)] -->|réplica read-only: schema source| SQL
  API -->|propostas, Q&A, minutas| VTX[Vertex AI Gemini]
  JOB --> VTX
  SM[Secret Manager] -.-> API & JOB
  API & WEB & JOB -.->|JSON estruturado, correlationId| LOG[Cloud Logging / Monitoring]
  AR[Artifact Registry] -.-> WEB & API & JOB
```

- **Cloud Run (web, api)**: stateless, com autoescala por concorrência e SSE nativo. A API usa `min-instances=1` para evitar cold start.
- **Cloud Run Job (pipeline)**: ingestão → auditoria dos contratos alterados → extração incremental. É o mesmo código do `npm run job:ingest`.
- **Cloud SQL PostgreSQL**: HA regional, PITR e Private IP. A origem chega ao schema `source` por replicação, e a aplicação só tem `SELECT` nele.
- **Vertex AI** via conta de serviço (ADC); **Secret Manager** para segredos; login via IdP corporativo (IAP) mantendo role e Regional como claims. **Cloud Storage** não foi necessário: a origem já entrega o texto extraído.

## 3. Modelo de domínio vs. tabelas de origem

```mermaid
erDiagram
  tb_contratos_mestre ||--o{ contract_snapshots : "cada versão observada"
  tb_contratos_mestre ||--|| contracts : normaliza
  contracts ||--o{ legal_events : "aditivo, prorrogação, suspensão, encerramento"
  tb_itens_lpu_origem ||--o{ price_entries : "versões (row_hash)"
  tb_medicoes_campo ||--o{ measurements : "versões (row_hash)"
  tb_faturas_sap ||--o{ invoice_movements : "fingerprint + ocorrência"
  invoice_movements ||--|| ledger_entries : "1 lançamento imutável"
  contracts ||--|| contract_balances : "lock + saldo consumido"
  tb_anexos_ged ||--o{ documents : "sha256 do conteúdo"
  documents ||--o{ ai_extractions : "hash + prompt_version"
  ai_extractions ||--o| extraction_reviews : "decisão humana"
  extraction_reviews ||--o{ legal_events : "somente se aprovado"
  contracts ||--o{ audit_findings : "versionadas (superseded_by)"
  audit_findings ||--o| finding_decisions : "confirmar / descartar"
  contracts ||--o{ ai_interactions : "Q&A e minutas"
```

- **Bitemporalidade**: resolvo `competence` (vigência de negócio) e `knownAt` (conhecimento observado): `GET /contracts/:id/state?competence=&knownAt=`. Uso o snapshot do mestre e as versões de eventos, LPU e medições vigentes no instante; A → B → A preserva três ocorrências.
- **Histórico preservado**: uma mudança gera nova versão; `core.contracts` é uma projeção atual, não o histórico. Ledger, decisões, revisões e audit log são *append-only* por trigger.
- **Dinheiro**: `NUMERIC(18,2)`/`NUMERIC(18,6)`, `decimal.js` com HALF_UP e arredondamento só no total do movimento; o frontend formata strings, sem `Number`.
- **Constraints com regra**: sinal do estorno por `CHECK`, um evento vigente por *slot*, uma extração válida por (contrato, hash, prompt) e uma decisão por versão de exceção.

## 4. Motor determinístico e governança de IA

Para cada lançamento SAP, o motor resolve medição, competência, versão contratual, preço vigente (com precedência total para vigências sobrepostas) e fator de SLA da categoria, e então roda as regras gerais e as da categoria. Cada exceção grava fórmula, operandos, política de SLA, linha de LPU, versão contratual, evidências e um `result_hash`. No reprocessamento, um resultado igual não grava nada; um resultado diferente substitui a versão anterior, e a decisão humana fica na versão decidida.

A IA **recomenda, mas não decide**. Uma extração passa por hash, dedup, limite de tokens, prompt versionado com delimitadores aleatórios, timeout, retry com backoff e validação zod. Depois verifico que a citação existe literalmente no documento e sinalizo *prompt injection* e duplicidade, até chegar a `PENDING_REVIEW`. Só `LEGAL_REVIEWER` efetiva eventos, com reauditoria na mesma transação. Equivalentes já aprovados são bloqueados; coincidências com o mestre exigem conciliação explícita ou justificativa de instrumento distinto. Se o Gemini cair, a extração fica `FAILED` (reprocessável), o Q&A emite um evento de erro e os endpoints financeiros seguem respondendo.

## 5. Escala multi-categoria (milhares de contratos, centenas de categorias)

- **Regras por categoria**: cada categoria é um `CategoryRulePack` (política de SLA + regras extras) registrado num registry, com fallback padrão. Uma nova categoria entra como um arquivo novo, sem tocar no núcleo, e um teste prova isso.
- **Unidade de trabalho = contrato**: a ingestão percorre o mestre em lotes por *keyset*, abrindo uma transação por contrato. Auditorias de contratos diferentes rodam em paralelo; as do mesmo contrato são serializadas por advisory lock e pelo lock da linha de saldo, compartilhado com a ingestão. Para escalar horizontalmente, o próximo passo é particionar os contratos entre tarefas paralelas do Cloud Run Job (`CLOUD_RUN_TASK_INDEX`), sem fila. O desenho por contrato já permite isso; ainda não implementei o particionamento.
- **Custo proporcional à mudança**: só audito contratos alterados e só envio à IA documentos com hash novo.
- **Índices** nas consultas quentes: preço por `(contract, item, valid_from desc)`, exceções abertas (parcial) e contratos por `(regional, categoria)`.

## 6. FinOps — estimativa mensal (premissas explícitas; nada aqui foi medido em produção)

Premissas de volume: 5.000 contratos, 4 Regionais, 200 usuários ativos. São 15.000 documentos novos ou alterados por mês (3 por contrato), com média de ~1.900 tokens de entrada e ~300 de saída por extração. O Q&A soma 44.000 perguntas/mês (10 por usuário/dia útil), com ~7.500 tokens de entrada (fatos + documentos, limitados a 24 mil caracteres) e ~400 de saída. São ainda 2.000 minutas/mês. Os preços são de lista, em USD: Gemini 3.8 Flash a US$ 1,50 / US$ 7,50 por 1M tokens (preço padrão a partir de 01/2027, conforme a página de preços do Vertex AI consultada em 12/2026), Cloud SQL Enterprise HA a US$ 0,0826 por vCPU-h e US$ 0,014 por GiB-h, e Cloud Run a US$ 0,000024 por vCPU-s ativo.

| Item | Cálculo | US$/mês (estimado) |
|---|---|---|
| Extração jurídica | 28,5M tokens in × 1,50 + 4,5M out × 7,50 | ~77 |
| Assistente Q&A | 330M in × 1,50 + 17,6M out × 7,50 | ~627 |
| Minutas | 2M in + 1M out | ~11 |
| Cloud SQL HA (2 vCPU, 8 GiB) + ~100 GB | 2×730×0,0826 + 8×730×0,014 + armazenamento | ~240 |
| Cloud Run (api + web, ~0,5 instância ativa média cada; job noturno) | vCPU/memória ativos + min-instance ociosa | ~80 |
| Logging, Monitoring, Secret Manager, Artifact Registry | ordem de grandeza | ~20 |
| **Total** | | **~1.050** |

O maior custo é o Q&A. Para controlá-lo, uso reserva atômica de limite por usuário/hora, teto de entrada e números já calculados; o próximo passo é usar *context caching* do Vertex. Sem a dedup por hash, reextrair à noite todos os documentos (~30 mil/dia) custaria **~US$ 4.600/mês**. Os únicos números **medidos** são os tokens gravados por chamada; no modo mock, são estimativas `caracteres/4`.
