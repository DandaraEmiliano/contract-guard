# Contract Guard

Plataforma de auditoria de medições operacionais e faturas SAP contra contratos corporativos vivos. Inclui as Trilhas A (backend) e B (full stack) do desafio.

![Visão geral da auditoria](docs/images/dashboard.png)

<table>
  <tr>
    <td width="50%"><img src="docs/images/finding-workspace.png" alt="Workspace da exceção: memória de cálculo, cláusula literal e minuta gerada por IA"></td>
    <td width="50%"><img src="docs/images/contract-timeline.png" alt="Linha do tempo jurídica com a versão vigente na competência"></td>
  </tr>
  <tr>
    <td><sub>Workspace da exceção: memória de cálculo determinística, cláusula literal e minuta da IA em streaming.</sub></td>
    <td><sub>Linha do tempo jurídica: versão vigente na competência e suspensão aprovada por humano a partir da extração da IA.</sub></td>
  </tr>
</table>

## O problema que resolvi

Um contrato muda ao longo da vida por eventos jurídicos não lineares: aditivos de preço parciais e retroativos, prorrogações sem verba, suspensões, encerramento antecipado com faturamento residual e estornos. As cinco tabelas de origem não ajudam: trazem datas em texto, aditivos em colunas fixas, prorrogação sobrescrita, LPU sem chave e com vigências abertas, SAP sem chave de linha e estornos positivos, e cláusulas críticas só em texto livre. Meu objetivo foi responder, de forma **determinística, explicável e auditável**, quanto era devido por cada cobrança, sob qual versão do contrato e por quê. A IA entra apenas como apoio de interpretação, sem autoridade sobre dinheiro.

## Minha abordagem

- **Origem intocada** (schema `source`) e uma camada própria (`core`) **bitemporal**: o que vale na competência separado do que o sistema sabia e quando.
- **Ledger append-only** com lock por contrato e idempotência por constraints.
- **Motor de regras puro** (sem I/O, sem IA), com regras gerais e *packs* por categoria (Strategy) e memória de cálculo completa em cada exceção.
- **IA governada**: extração com schema validado, citação literal verificada, dedup por hash, retry/timeout e **aprovação humana** obrigatória.
- **Cockpit Next.js** em que os dados financeiros aparecem imediatamente e a IA faz streaming em painéis independentes.

Os detalhes estão em [ARCHITECTURE.md](ARCHITECTURE.md) e [DECISIONS.md](DECISIONS.md), e a rastreabilidade requisito → código → teste em [docs/TRACEABILITY.md](docs/TRACEABILITY.md).

## Como executar

### Opção 1 — Docker Compose (recomendado)

```bash
cp .env.example .env              # opcional: o compose já tem defaults para o modo mock
docker compose up --build
```

O serviço `setup` aplica as migrations, cria os usuários de demonstração, carrega as fixtures de origem e roda o mesmo pipeline de produção (ingestão → auditoria → extração mock). Depois disso:

- Cockpit: http://localhost:3000
- API + Swagger: http://localhost:3001/docs (OpenAPI exportado em [docs/openapi.json](docs/openapi.json))

Para conferir o stack em containers, rode `./scripts/compose-smoke.sh` (bash; macOS/Linux ou WSL). Ele sobe o compose e verifica 11 pontos: saúde da API, setup concluído, login, isolamento entre Regionais, saldo do ledger, exceções determinísticas, extrações pendentes de revisão, streaming do Q&A com a latência simulada, cockpit e Swagger. `KEEP_STACK=0` derruba o stack no final.

### Opção 2 — Local (Node 22 + PostgreSQL 16)

```bash
npm ci
createdb contract_guard && createdb contract_guard_test
cp .env.example .env && set -a && . ./.env && set +a   # ajuste DATABASE_URL
npm run build
npm run db:seed        # migrations + usuários + fixtures + pipeline
npm run start -w apps/api                      # :3001
API_INTERNAL_URL=http://localhost:3001 npm run start -w apps/web   # :3000
```

`npm run db:reset` zera o schema `core` e reexecuta tudo (útil para repetir os cenários). `npm run job:ingest` executa o pipeline incremental, como o Cloud Run Job faria.

### Usuários de demonstração

A senha de todos é o valor de `SEED_USER_PASSWORD` (padrão local: `ContractGuard@2026`).

| E-mail | Perfil | Regional |
|---|---|---|
| ana.auditora@sul.local | AUDITOR | SUL |
| carlos.juridico@sul.local | LEGAL_REVIEWER | SUL |
| vera.leitura@sul.local | VIEWER | SUL |
| bruno.auditor@sudeste.local | AUDITOR | SUDESTE |
| diana.juridico@sudeste.local | LEGAL_REVIEWER | SUDESTE |

## Testes

```bash
npm run test -w apps/api               # unitários + integração/e2e (PostgreSQL real)
npm run test:unit -w apps/api          # só unitários, sem banco
TEST_DATABASE_URL=postgres://... npm run test:integration -w apps/api
npm run lint && npm run typecheck && npm run build
```

Os testes de integração recriam o schema a partir das migrations reais a cada execução. A suíte cobre precisão monetária, resolução temporal, todos os cenários do PDF, idempotência, concorrência (ingestões e auditorias paralelas), reprocessamento, bitemporalidade, isolamento entre Regionais (13 rotas), RBAC, falhas do Gemini (503, 400, JSON inválido, timeout), aprovação humana, *prompt injection*, streaming e limite de uso da IA.

## Modo mock e Gemini real

O desafio permite explicitamente o modo mock: não é necessário obter ou compartilhar uma chave para reproduzir a entrega. Use o mock para a avaliação local e mantenha qualquer credencial real apenas no ambiente autorizado, fora do Git.

- **Mock (padrão, `AI_PROVIDER=mock`)**: roda offline e sem credenciais. Ele lê apenas o bloco do documento enviado no prompt, e a sua saída passa pela **mesma** validação, dedup e revisão humana do Gemini. Ele também simula de 5 a 6 s de latência no streaming (`MOCK_AI_LATENCY_*`).
- **Gemini via Vertex AI (recomendado)**: `AI_PROVIDER=gemini`, `GOOGLE_CLOUD_PROJECT=<projeto>`, `GOOGLE_CLOUD_LOCATION=us` (multirregião dos EUA, compatível com o modelo padrão; consulte as [regiões disponíveis no Vertex AI](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/locations)), com credenciais ADC (`gcloud auth application-default login` local, ou a conta de serviço do Cloud Run com `roles/aiplatform.user`).
- **Gemini API key**: `AI_PROVIDER=gemini`, `GEMINI_API_KEY=<chave>` e `GOOGLE_CLOUD_PROJECT` vazio.
- Modelo: `GEMINI_MODEL` (padrão `gemini-3.8-flash`; o `gemini-2.5-flash` foi aposentado no Vertex AI). Também é possível configurar timeout, tentativas, backoff, limite de tokens e limite por usuário/hora no `.env`.

## Como reproduzir os cenários de negócio

Com o stack de pé e um login de **auditor**, os resultados abaixo aparecem logo após o seed. Os números foram conferidos pelo teste `audits every seeded scenario with the expected amounts`.

| Contrato (Regional) | Cenário | O que observar |
|---|---|---|
| CT-1001 (SUL) | Reajuste retroativo com `dt_fim_vigencia` NULL sobreposta | `Reajuste retroativo pendente`: esperado R$ 9.000,00, cobrado R$ 8.000,00, diferença −R$ 1.000,00; a memória mostra as linhas LPU candidatas 2 e 1 |
| CT-1001 | SLA de 95,06% sem deflator | `Deflator de SLA não aplicado`: fator 0,97, esperado R$ 13.095,00, cobrado R$ 13.500,00 |
| CT-1001 | Duas linhas idênticas no MIRO 5100000005 e estorno positivo no 5100000004 | `Quantidade faturada > medida` (100 × 50); o estorno entra como −R$ 1.000,00 no ledger |
| CT-2002 (SUDESTE) | Prorrogação sem verba (`dt_prorrogacao_fim`) e fatura sem boletim | Execução em agosto é válida pela prorrogação; `Teto contratual excedido` em R$ 6.500,00; `Fatura sem boletim` |
| CT-2001 (SUDESTE) | Regra específica de SUPORTE_TI e SLA com piso | `Faturado antes da aprovação` e deflator de 90/98 (R$ 6.428,57) |

Os cenários que dependem de **texto jurídico** só mudam a auditoria após a revisão humana. Isso é o comportamento esperado:

1. Entre como **carlos.juridico@sul.local**, abra o **CT-1002** e veja as extrações em "Aguardando revisão". Aprove a proposta do `ct1002_suspensao.pdf`. A auditoria é reprocessada e surge `Execução durante suspensão` (cobrado R$ 8.500,00, devido R$ 0,00). A proposta equivalente vinda de `ds_obs_juridica` é sinalizada e não pode ser aplicada novamente.
2. No **CT-1001**, o aditivo 1 do GED coincide com `vl_aditivo_1`: selecione a conciliação com o mestre e justifique para substituir a premissa de data sem somar o valor duas vezes. O `ct1001_aditivo02_rascunho.pdf` contém uma instrução de *prompt injection*. A extração fica sinalizada e só pode ser aprovada com justificativa; o esperado é rejeitá-la.
3. Entre como **diana.juridico@sudeste.local** e aprove o termo de encerramento do **CT-2001** (data de corte 30/09/2025). A execução de 20/09 faturada em 15/10 continua válida (residual), e a de 05/10 vira `Execução após encerramento`.
4. Na linha do tempo, troque a **competência** (por exemplo, 15/06/2025 no CT-1002) para ver qual versão contratual vale naquela data.
5. Na tela de uma exceção, clique em **Gerar minuta**: a memória de cálculo e as cláusulas já estão na tela enquanto a IA ainda está no streaming (5–6 s no mock). No contrato, use o **Assistente** para perguntas.

## O que validei nesta versão (e o que não consegui validar)

Histórico da entrega inicial (registro em PROMPTS.md):

- 112 testes Jest passando na entrega inicial: 59 unitários e 53 de integração/e2e contra PostgreSQL 16 real. A suíte de integração foi repetida 3 vezes seguidas, sem falhas intermitentes.
- Cobertura medida com `jest --coverage`, excluindo CLIs, `main.ts` e jobs: **90,61% das instruções, 75,62% dos branches, 91,83% das linhas**. O adapter real do Gemini não é coberto, porque não houve chamada real.
- `lint`, `typecheck` e `build` da API e do web; seed completo; fluxos do cockpit (login, dashboard, workspace, streaming da minuta, aprovação jurídica, Q&A) exercitados em Chrome headless.
- **Docker Compose de ponta a ponta no GitHub Actions** (job `Docker Compose smoke test`): o stack sobe do zero e as 11 verificações do `scripts/compose-smoke.sh` passam. O Q&A em streaming levou 6 s com a latência simulada. Esse teste encontrou um bug real: o healthcheck usava `localhost`, que no Alpine resolve para IPv6 enquanto a API escuta em IPv4. Corrigi usando `127.0.0.1`.

**Revisão de robustez:** novos testes exercitam versões A → B → A, vigência futura, aprovação concorrente, conciliação jurídica, rollback da aprovação e reserva de limite de IA em paralelo. A memória do excesso de teto usa o pico real e sua versão, preservando o primeiro cruzamento. A terceira rodada validou 121 testes (62 unitários e 59 de integração/e2e). O [CI da main](https://github.com/DandaraEmiliano/contract-guard/actions/runs/50416074642) confirmou também o smoke test do Docker Compose e as imagens. A revisão da configuração de IA acrescentou cinco testes unitários, elevando a suíte unitária para 67 testes passando; o histórico e os limites de validação constam no [PROMPTS.md](PROMPTS.md).

Não validado aqui:

- Chamadas reais ao Vertex AI/Gemini: não havia credenciais. O adapter segue a API do SDK `@google/genai` e está isolado atrás da mesma porta do mock.
- Nenhum custo de nuvem foi medido; o FinOps é uma estimativa com premissas explícitas.

## Limitações que identifiquei

- O login usa usuários locais com JWT (seed); em produção, o caminho é o IdP corporativo. Não há rate limit no login nem revogação de token antes da expiração (1 h).
- Mudanças de Regional ou role só valem no próximo token.
- `vl_aditivo_1/2` não têm data na origem; assumi vigência desde o início, e um aditivo datado prevalece quando o Jurídico confirma que representa o mesmo instrumento. Sem identificador jurídico confiável, coincidência de valor sozinha não autoriza conciliação. A migration não corrige duplicidades históricas já aprovadas automaticamente.
- Linhas apagadas no SAP não são "desfeitas" no ledger (premissa: a correção chega como ESTORNO). Sem chave estável de linha, o preenchimento posterior de uma referência NULL por UPDATE na origem exige conciliação operacional; não infiro a identidade nem reescrevo o ledger.
- O mock é baseado em regras: serve para executar e testar os fluxos, não para medir a qualidade de extração do Gemini.
- A bitemporalidade cobre versões observadas: não recupera alterações realizadas e revertidas na origem entre duas ingestões.
- O particionamento do pipeline em tarefas paralelas do Cloud Run Job está desenhado, mas não implementado.

## Próximos passos em produção

1. Integrar o IdP (Identity Platform/IAP) e usar o claim de Regional vindo dele, com revogação de sessão.
2. Avaliar a extração com Gemini real sobre um conjunto anotado de documentos (precisão/recall por tipo de evento) antes de aumentar o volume.
3. Usar *context caching* do Vertex no Q&A, o maior custo estimado, e ter um orçamento por Regional.
4. Particionar o Cloud Run Job por contrato e configurar alertas (exceções críticas, extrações `FAILED`, latência p95 da IA).
5. Mover os parâmetros dos *packs* de categoria (metas, faixas, pisos) para configuração versionada, com aprovação.
6. Fazer RLS no PostgreSQL por Regional como segunda barreira, além do filtro em todas as queries.

## Estrutura

```
apps/api      NestJS (ingestão, ledger, motor, IA, auth, BFF)   apps/web   Next.js App Router (cockpit)
db/migrations SQL versionado (source + core)                    db/seeds   fixtures das tabelas de origem
docs/         rastreabilidade, roteiro de defesa, OpenAPI       .github/   CI
```

Uso de IA no desenvolvimento: [PROMPTS.md](PROMPTS.md). Roteiro de defesa técnica: [docs/DEFESA_TECNICA.md](docs/DEFESA_TECNICA.md).
