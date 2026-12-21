# Uso de IA no desenvolvimento

O desafio libera o uso de IA desde que os principais prompts e ajustes sejam documentados. Na entrega inicial, usei o **Claude (Anthropic)** como par de engenharia em uma sessão contínua, com acesso a um ambiente Linux (Node 22, PostgreSQL 16, Chrome headless) e permissão de push neste repositório. Registro aqui o que de fato aconteceu: o que pedi, o que a IA propôs, o que eu validei e o que foi verificado por execução. Na entrega inicial, não houve chamadas a modelos de IA reais dentro do produto: o Gemini real não foi exercitado; os fluxos de IA rodaram com o provider mock.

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

## 4. Verificações executadas na entrega inicial (não estimadas)

Comandos executados no ambiente da sessão; os números são os que os comandos imprimiram:

- `npm test -w apps/api`: **59 testes unitários** e **53 de integração/e2e** passando contra PostgreSQL 16. A suíte de integração foi repetida 3 vezes sem falha intermitente.
- `jest --coverage` (excluindo CLIs, `main.ts` e jobs): 90,61% das instruções, 75,62% dos branches, 91,83% das linhas.
- `npm run lint`, `npm run typecheck`, `npm run build` (API e web) sem erros; `npm run db:seed`/`db:reset` executando o pipeline completo.
- Fluxos do cockpit em Chrome headless: login, dashboard, workspace da exceção, streaming da minuta (5–6 s), aprovação jurídica com reprocessamento e Q&A.
- Contagem de páginas de ARCHITECTURE.md (3) e DECISIONS.md (2), convertendo para PDF A4 com fonte de 11 pt.

- GitHub Actions verde no `main`: lint, typecheck, testes unitários e de integração com PostgreSQL, build, construção das imagens Docker `api` e `web` e smoke test do `docker compose` completo (11 verificações, incluindo isolamento entre Regionais e streaming de 6 s).

Não executado: chamadas reais ao Gemini (sem credenciais).

## 5. Segunda rodada: Docker, imagens e decisões

Resumo do pedido enviado depois da primeira entrega (não é uma transcrição literal):

> Solicitei que fossem executados os testes pertinentes ao Docker, atualizada a documentação e incluída uma imagem da interface no README. Pedi também recomendações sobre as decisões de engenharia e que o registro dessas escolhas fosse redigido em primeira pessoa.

O que aconteceu:

- A sessão não tinha acesso ao meu computador. Para testar em Docker real, a IA criou `scripts/compose-smoke.sh` e um job de CI que sobe o `docker compose` completo e exercita o stack.
- Na primeira execução, a API ficou `unhealthy`: o healthcheck usava `localhost`, que no Alpine resolve para IPv6, enquanto a API escuta em IPv4. A correção foi usar `127.0.0.1`, e a execução seguinte passou nas 11 verificações.
- As capturas de tela do README foram geradas em Chrome headless sobre o stack local com os dados de seed.
- A descrição dos eventos na linha do tempo passou a usar datas e valores no formato brasileiro.
- **Decisões**: pedi que a IA recomendasse a melhor opção nas premissas financeiras em aberto. Ela reavaliou as sete premissas e recomendou mantê-las. O ponto mais discutível era o aditivo sem data: ignorá-lo até haver data geraria falsos "teto excedido" para um aditivo que o mestre declara existir. **Decidi adotar todas como decisões do projeto**, conforme registrado em DECISIONS.md.

## 6. Terceira rodada — revisão crítica e robustez (18/12/2026)

Depois da entrega inicial, solicitei uma revisão do repositório contra o enunciado original. Pedi que fossem corrigidas as lacunas identificadas, com atenção à consistência do saldo, às versões contratuais e à concorrência, e que minhas decisões fossem registradas em primeira pessoa.

> consegue fazer isso para mim? essa correção e melhoria, principalmente mostrando em primeira pessoa nos ajustes manuais do prompts.md que tomei decisoes?

Usei o ChatGPT como apoio nesta revisão. A avaliação identificou quatro riscos prioritários: perder o histórico na sequência A → B → A; permitir que chamadas concorrentes ultrapassassem a quota do assistente; aplicar duas vezes o mesmo instrumento jurídico; e associar o maior excesso de saldo à versão incorreta do contrato. Solicitei correções no código, na migration, na interface de revisão e nos testes de regressão.

## 7. Ajustes manuais e decisões que tomei

Minha atuação foi orientar a revisão, definir prioridades e aprovar explicitamente as decisões abaixo após a apresentação das alternativas. Mantive o cálculo financeiro fora da IA: minha escolha foi tratar consistência e rastreabilidade como requisitos, não como detalhes de implementação.

| Decisão que aprovei | Por que tomei essa decisão | Ajuste implementado com apoio de IA |
|---|---|---|
| **Decidi preservar todas as versões históricas observadas e não apenas hashes distintos.** | Um registro que volta ao valor anterior é uma nova ocorrência no tempo. Sem isso eu perderia a capacidade de explicar uma auditoria passada. | Migration 004 remove a unicidade histórica por hash, preserva a unicidade corrente, e a consulta `knownAt` usa o snapshot do mestre, LPU, medições e eventos da época. |
| **Decidi exigir conciliação explícita pelo revisor quando um aditivo coincide com o dado mestre.** | O mesmo valor não prova identidade jurídica. Prefiro exigir uma decisão justificada do que aumentar o teto duas vezes ou descartar um aditivo legítimo. | O Jurídico identifica o slot mestre correspondente ou declara que é outro instrumento. O vínculo preserva os dois fatos e dá precedência ao instrumento aprovado, com trilha no audit log. |
| **Decidi impedir a aplicação repetida de eventos jurídicos equivalentes já aprovados.** | Um botão desabilitado na interface não protege contra requisições paralelas. A decisão precisa ser verificada no backend, no instante da aprovação. | Revalidação semântica sob lock por contrato, inclusive entre documentos distintos. A aprovação e a reauditoria são persistidas na mesma transação; se a auditoria falhar, a decisão não fica parcialmente aplicada. |
| **Decidi reservar o orçamento de IA atomicamente no PostgreSQL.** | A checagem seguida de inserção fora de uma transação permitia exceder a quota com requisições simultâneas. Não quero trocar previsibilidade financeira por concorrência irrestrita. | Advisory lock por usuário + contagem e inserção na mesma transação; libero o lock antes do streaming. O motor determinístico continua disponível mesmo quando a IA retorna HTTP 429. |

Também solicitei que a memória de cálculo demonstrasse o excesso efetivamente observado, com a versão contratual aplicável naquele movimento. A revisão ajustou o motor para separar o primeiro cruzamento do teto do maior excesso (inclusive quando um aditivo altera o teto e um estorno reduz o consumo). Optei por manter a premissa de emissão da NF para consumo do teto e competência da execução para preço e vigência do serviço.

**Transparência sobre os ajustes manuais:** minha intervenção nesta rodada foi a definição das prioridades, a solicitação das correções e a aprovação das quatro decisões de engenharia. A implementação, a escrita dos testes e a execução local foram assistidas por IA. Não reivindico ter digitado manualmente código que não editei, nem ter executado pessoalmente verificações que foram executadas no ambiente assistido. O objetivo deste registro é permitir que eu defenda as escolhas, os trade-offs e os resultados, com evidências no repositório.

## 8. Validação da terceira rodada

Solicitei a execução real dos comandos, sem estimativas de sucesso. Os resultados obtidos na revisão foram:

- `npm test -w apps/api`: **62 testes unitários + 59 testes de integração/e2e = 121 passando**, com PostgreSQL 16.16 real e provider de IA mock.
- Nove novos casos de regressão: valor igual com data jurídica distinta, evento futuro, excesso máximo com mudança de teto e estorno, histórico A → B → A, aprovações concorrentes, conciliação de aditivo, quota de IA em paralelo, rollback da aprovação com falha da auditoria e reconstrução histórica de revisões.
- `npm run lint`, `npm run typecheck` e `npm run build`: API e web validadas.
- OpenAPI regenerado com o novo comando de conciliação.

Não repeti nesta rodada o smoke test de Docker Compose ou a contagem de páginas em PDF; também não medi novamente a cobertura nem executei o Gemini real. Os números da seção 4 pertencem à entrega inicial. A migration não consegue recuperar versões já perdidas antes da primeira observação ou conciliar automaticamente instrumentos históricos sem identificação confiável.

## 9. Revisão de configuração do Gemini

Solicitei uma última conferência sobre a necessidade da chave do Gemini para atender integralmente ao desafio. O enunciado permite explicitamente a configuração com chave real ou mock. A revisão preservou o mock como padrão, sem incluir credenciais no Git, e identificou uma incompatibilidade no endpoint padrão do Vertex AI: `us-central1` foi substituído por `us` (multirregião dos EUA), compatível com o modelo configurado segundo a [documentação de regiões do Vertex AI](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/locations). A configuração continua substituível via ambiente conforme a política de implantação.

Foram adicionados cinco testes unitários de configuração: mock sem credenciais, Gemini API key, Vertex AI com endpoint padrão, configuração de região alternativa e rejeição do modo real sem credenciais. A suíte unitária passou com **67 testes**. Esses testes não fazem chamadas externas nem comprovam a qualidade da extração com o modelo real.

Após a integração da terceira rodada na `main`, o [GitHub Actions](https://github.com/DandaraEmiliano/contract-guard/actions/runs/50416074642) concluiu com sucesso o pipeline de qualidade, o smoke test do Docker Compose e a construção das imagens. A cobertura e as chamadas externas ao Gemini não foram reavaliadas.
