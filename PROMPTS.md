# Uso de IA no desenvolvimento

O desafio libera o uso de IA desde que os principais prompts e ajustes sejam documentados. Usei o **Claude (Anthropic)** como par de engenharia em uma sessão contínua, com acesso a um ambiente Linux (Node 22, PostgreSQL 16, Chrome headless) e permissão de push neste repositório. Registro aqui o que de fato aconteceu: o que pedi, o que a IA propôs, o que eu validei e o que foi verificado por execução. Não houve chamadas a modelos de IA dentro do produto durante o desenvolvimento: o Gemini real não foi exercitado; os fluxos de IA rodaram com o provider mock.

## 1. Prompt principal

Enviei um prompt estruturado (resumo fiel; o original tem 15 seções) junto com o PDF do desafio:

> Atue como meu parceiro técnico de engenharia de software e arquitetura (nível Staff/Principal) [...] Meu objetivo é desenvolver uma solução completa, funcional, executável e tecnicamente diferenciada para o desafio técnico anexado. [...] Implemente integralmente a Trilha A [...] e a Trilha B como diferencial [...] Utilize obrigatoriamente NestJS, TypeScript strict, PostgreSQL, Next.js App Router, Vertex AI/Gemini, Jest, Docker, GitHub Actions [...] Não invente regras de negócio: quando uma regra não estiver especificada, apresente a premissa, a justificativa e o impacto. [...] Apresente inicialmente as decisões propostas para minha validação. [...] Não invente ações, validações manuais, resultados ou experiências que não aconteceram. [...] Execute efetivamente os testes, o build, o lint e a validação de tipos. Não invente percentuais de cobertura.

As seções cobriam: análise do PDF e matriz de rastreabilidade; decisões arquiteturais com alternativas e trade-offs; modelagem temporal/bitemporal e ledger; motor determinístico com regras por categoria; IA com governança (schema, hash, retry, injection, human-in-the-loop, mock via `.env`); cockpit com streaming e latência simulada; segurança e isolamento por Regional; testes reais; FinOps; documentação em primeira pessoa; e revisão final crítica com roteiro de defesa. Pedi também commits separados por etapa, feitos com a minha identidade.

## 2. O que a IA propôs e o que eu decidi

Antes de qualquer código, a IA apresentou uma análise do PDF com regras implícitas que eu precisava avaliar: SAP sem `cd_item_servico` (o item só vem pelo boletim), prorrogação sobrescrita, saldo de origem apenas inicial, suspensão/corte só em texto livre e MIRO sem chave de linha. Ela também propôs sete premissas financeiras: precedência de preço em vigências sobrepostas, fórmula do deflator, arredondamento, tratamento de retroativos, o que consome saldo, residual pós-corte e estratégia de concorrência. Além disso, propôs a arquitetura (monólito modular, `pg` + SQL, mock com mesma validação do Gemini). Segui com essas propostas sem pedir alterações; elas estão registradas em [DECISIONS.md](DECISIONS.md) e são de minha responsabilidade defender.

Mudanças em relação à proposta inicial, feitas durante a implementação e explicadas a mim:

- **Kysely → `pg` com SQL puro**: menos camadas para controlar locks e `NUMERIC`.
- **NestJS 11 em vez de 12**: o 12 é ESM-only, o que complica o Jest.
- **Modelo padrão `gemini-3.8-flash`**: a documentação do Vertex AI consultada em 12/2026 lista o `gemini-2.5-flash` com retirement em 20/10/2026.

## 3. Problemas encontrados pelos testes e corrigidos (pela IA, na mesma sessão)

Registro porque mostram que os testes pegaram erros reais, e não só confirmaram o código:

| Problema | Como apareceu | Correção |
|---|---|---|
| Reajuste retroativo não era detectado quando a origem fechava a vigência anterior | Teste de integração `applies a retroactive adjustment published later` falhou | O resolvedor passou a buscar a versão de preço anterior ignorando `valid_to` (commit `fix(domain)`) |
| Vários `client.query` concorrentes no mesmo client `pg` | Aviso de depreciação do `pg` nos testes | Leituras da auditoria feitas em sequência |
| zod v4 executa refinamentos mesmo com campo inválido, e `decimal.js` lançava exceção com `"1.000,00"` | Teste unitário do validador | Revalidação do formato antes de converter |
| Ação de auditoria gravada como `AI_EXTRACTION_REJECTD` | Teste e2e do fluxo de revisão | Mapeamento explícito da ação |
| A sinalização de duplicidade ficava desatualizada após uma aprovação | Teste e2e de duplicidade | Recalculada na leitura contra os eventos vigentes |
| Leitura inconsistente possível entre ingestão e auditoria do mesmo contrato | Revisão crítica da IA | A auditoria passou a compartilhar o lock por contrato (commit `fix(audit)`); teste concorrente adicionado |
| Mensagem de sucesso sumia após aprovar uma extração (o formulário desmonta) | Verificação da UI em Chrome headless | Exibição do revisor, decisão e comentário em cada extração |

## 4. Verificações executadas (não estimadas)

Comandos executados no ambiente da sessão; os números são os que os comandos imprimiram:

- `npm test -w apps/api`: **59 testes unitários** e **53 de integração/e2e** passando contra PostgreSQL 16. A suíte de integração foi repetida 3 vezes sem falha intermitente.
- `jest --coverage` (excluindo CLIs, `main.ts` e jobs): 90,61% das instruções, 75,62% dos branches, 91,83% das linhas.
- `npm run lint`, `npm run typecheck`, `npm run build` (API e web) sem erros; `npm run db:seed`/`db:reset` executando o pipeline completo.
- Fluxos do cockpit em Chrome headless: login, dashboard, workspace da exceção, streaming da minuta (5–6 s), aprovação jurídica com reprocessamento e Q&A.
- Contagem de páginas de ARCHITECTURE.md (3) e DECISIONS.md (2), convertendo para PDF A4 com fonte de 11 pt.

- GitHub Actions verde no `main`: lint, typecheck, testes unitários e de integração com PostgreSQL, build, construção das imagens Docker `api` e `web` e smoke test do `docker compose` completo (11 verificações, incluindo isolamento entre Regionais e streaming de 6 s).

Não executado: chamadas reais ao Gemini (sem credenciais).

## 5. Segunda rodada: Docker, imagens e decisões

Prompt enviado depois da primeira entrega:

> abri o docker teste o que precisa ser testado e atualize a doc, também coloque no readme uma imagem da interface, e decida o melhor e coloque que eu decidi

O que aconteceu:

- A sessão não tinha acesso ao meu computador. Para testar em Docker real, a IA criou `scripts/compose-smoke.sh` e um job de CI que sobe o `docker compose` completo e exercita o stack.
- Na primeira execução, a API ficou `unhealthy`: o healthcheck usava `localhost`, que no Alpine resolve para IPv6, enquanto a API escuta em IPv4. A correção foi usar `127.0.0.1`, e a execução seguinte passou nas 11 verificações.
- As capturas de tela do README foram geradas em Chrome headless sobre o stack local com os dados de seed.
- A descrição dos eventos na linha do tempo passou a usar datas e valores no formato brasileiro.
- **Decisões**: pedi que a IA recomendasse a melhor opção nas premissas financeiras em aberto. Ela reavaliou as sete premissas e recomendou mantê-las. O ponto mais discutível era o aditivo sem data: ignorá-lo até haver data geraria falsos "teto excedido" para um aditivo que o mestre declara existir. **Decidi adotar todas como decisões do projeto**, conforme registrado em DECISIONS.md.

## 6. Ajustes manuais

Até esta versão, **não fiz alterações manuais no código** gerado; minha atuação foi definir o prompt, o escopo, a identidade dos commits e acompanhar as entregas. Se eu ajustar algo depois desta entrega, registro aqui, com o commit correspondente.
