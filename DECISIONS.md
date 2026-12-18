# Decisões de engenharia

Formato: **problema → alternativas → escolha e motivo → trade-off aceito → como validei → evolução**.

**1. Monólito modular.** O domínio é coeso e financeiro (saldo, vigência e auditoria precisam de transações locais). Considerei microsserviços com mensageria e descartei: eles trariam consistência eventual justamente onde preciso de atomicidade. Optei por módulos NestJS com dependências de sentido único e o motor em código puro. Aceitei deploy único da API. Validei com 112 testes automatizados no mesmo processo e um BFF que só depende de serviços exportados. Para evoluir, extrairia o pipeline de IA como worker separado se o volume pedir, porque ele já é isolado atrás de uma porta.

**2. Ledger append-only com lock por contrato.** Chamadas paralelas (ingestões, auditorias, revisões) podiam duplicar lançamentos ou ler um contrato "pela metade". Considerei `SERIALIZABLE` global, locks otimistas e fila por contrato. Priorizei a consistência financeira em detrimento de throughput por contrato: toda mutação toma `FOR UPDATE` na linha `contract_balances`, a auditoria toma `FOR SHARE` mais um advisory lock, e a idempotência vem de constraints `UNIQUE` (`ON CONFLICT DO NOTHING`). Contratos diferentes seguem em paralelo. Os testes disparam 6 ingestões simultâneas e auditorias concorrentes contra PostgreSQL real e verificam que o saldo é igual à soma do ledger e que não há linhas duplicadas. Triggers bloqueiam UPDATE/DELETE no ledger.

**3. Bitemporalidade por supersessão, não event sourcing completo.** A origem sobrescreve `dt_prorrogacao_fim` e os aditivos, e o reajuste chega retroativo. Considerei event sourcing puro e o update in place; descartei o primeiro pelo custo de projeções e o segundo porque perde a trilha. Decidi versionar linhas com `recorded_at`/`superseded_at` mais `effective_*`, guardar um snapshot de cada versão do mestre e resolver o estado por `competência` e `knownAt`. Aceitei consultas um pouco mais verbosas (predicado `KNOWN_AT`). Validei reconstruindo o contrato "como era conhecido" antes de uma prorrogação e de uma aprovação humana.

**4. Motor determinístico com Strategy por categoria.** São centenas de categorias, e a fórmula do deflator não está definida no PDF. Considerei regras em tabela/DSL e descartei pelo custo de um interpretador e pela dificuldade de testar. Escolhi o `CategoryRulePack` (política de SLA + regras extras) num registry com fallback, de modo que o núcleo nunca testa o código da categoria. Aceitei que uma nova categoria exige deploy. Um teste registra uma categoria nova sem tocar no motor, e outro prova determinismo byte a byte com entrada embaralhada. A evolução natural é carregar parâmetros (meta, faixas, piso) de configuração versionada.

**5. IA recomenda, humano decide.** Documentos jurídicos são texto livre e podem conter instruções maliciosas. Considerei aplicar automaticamente acima de um limiar de confiança e descartei, porque confiança de LLM não é evidência. A saída da IA é sempre `PENDING_REVIEW`. Valido com zod, verifico se a citação existe literalmente no texto (o que bloqueia alucinação), sinalizo *prompt injection* e duplicidade (recalculada na leitura) e exijo justificativa para aprovar documento suspeito. Aceitei mais trabalho do revisor. Validei com testes de citação inventada, JSON inválido, 503/400/timeout com retry e documento malicioso. A minuta e o Q&A recebem números já calculados e nunca os produzem. Rejeitei RAG e banco vetorial: o contexto de um contrato cabe no prompt com teto de tokens.

**6. `pg` + SQL puro e NestJS 11.** Preciso controlar locks, `NUMERIC` e índices parciais. Considerei Prisma/TypeORM e Kysely (este era minha proposta inicial). Escolhi SQL parametrizado em repositórios e migrations SQL com checksum e advisory lock, porque o SQL que roda é o SQL revisado. Aceitei mapear tipos à mão. Fiquei no NestJS 11 porque o 12 é ESM-only e o Jest com ESM ainda é instável; aceitei não usar a versão mais nova. Validei com migrations aplicadas do zero em cada execução da suíte de integração.

**7. Identidade de movimento SAP.** `nr_doc_miro` repete entre linhas, e linhas idênticas podem ser legítimas. Considerei chave por (MIRO, boletim) e descartei porque colapsa duplicidades reais. A chave é `(contrato, MIRO, sha256 do conteúdo da linha, ocorrência)`. O estorno vem positivo da origem e é negado no ledger, com `CHECK` no banco. Aceitei que, se a origem apagar uma linha, eu não a "desfaço" (premissa: correções chegam como ESTORNO). O teste preserva duas linhas idênticas e as acusa como faturamento acima do medido.

## Premissas financeiras (não definidas no PDF; todas configuráveis ou isoladas)

Decidi adotar as premissas abaixo como regras do projeto. A proposta veio do desenvolvimento assistido por IA (ver PROMPTS.md).

| Tema | Premissa adotada | Impacto |
|---|---|---|
| Preço com vigências sobrepostas / `dt_fim` NULL | Vale `valid_from` mais recente ≤ competência; empate por `nr_aditivo` e depois por `id_seq` | Resolução total e determinística |
| Reajuste retroativo | Cobrança com o preço anterior ao aditivo gera `RETROACTIVE_ADJUSTMENT_PENDING` (diferença a complementar) | Separa erro de preço de complemento devido |
| Deflator de SLA (meta 98%) | Padrão `min(1, SLA/meta)`; LIMPEZA por faixas; SUPORTE_TI com piso de 0,90 | A política aplicada vai para a memória de cálculo |
| Arredondamento | HALF_UP com 2 casas, só no total do movimento | Sem erro acumulado |
| `vl_aditivo_1/2` sem data | Efetivo desde o início do contrato | Teto conservador; um aditivo com data aprovado via IA prevalece |
| Prorrogação | Estende o prazo, nunca o teto | `CEILING_EXCEEDED` quando o consumo passa o teto |
| Encerramento antecipado | Faturamento residual é válido se a execução for ≤ data de corte, qualquer que seja a emissão | Execução após o corte gera exceção crítica |
| Saldo | Consumo = soma dos movimentos SAP (fatura − estorno), não medições; `vl_saldo_calculado` é só informativo | Saldo vem sempre do ledger |
| Fatura sem boletim | Consome saldo, mas fica `UNREFERENCED_INVOICE` até o boletim chegar e é reconciliada no reprocessamento | Nenhum valor some do controle |
