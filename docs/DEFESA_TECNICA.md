# Roteiro de defesa técnica

Perguntas que espero de uma banca técnica e como respondo, apontando sempre para o código e os testes.

## Domínio e dinheiro

**Como você garante que o valor devido é reproduzível?**
O cálculo acontece em `audit/engine`, que é código puro: recebe um `AuditInput` e devolve exceções sem acessar banco, relógio ou IA. O teste `is deterministic: same input, identical output regardless of input order` compara a saída serializada byte a byte com a entrada embaralhada. Cada exceção grava um `result_hash`. Se eu reprocessar com os mesmos dados, o hash é o mesmo e nada é gravado.

**Por que não usar float?**
`0.1 + 0.2` já falha. Uso `NUMERIC` no banco e um clone isolado do `decimal.js` com HALF_UP. A função `money()` chega a recusar `number` não inteiro. Arredondo uma única vez, no total do movimento: o fator de SLA de 90/98 fica com precisão total, o que dá R$ 6.428,57 em vez de um valor desviado (teste `rounds half-up to 2 decimals only at the end`). No frontend, só formato strings.

**Qual preço vale quando duas vigências se sobrepõem?**
O registro com `valid_from` mais recente que seja ≤ à competência; em caso de empate, o maior `nr_aditivo_origem` e depois o maior `id_seq`. A ordem é total, então a resposta não depende da ordem de leitura. A memória de cálculo lista os candidatos (`overlappingCandidates`) e a regra aplicada, para o auditor ver por que aquele preço venceu.

**Como diferencia reajuste retroativo de erro de preço?**
Se o preço cobrado é exatamente o da versão anterior ao aditivo que alcança a competência, classifico como `RETROACTIVE_ADJUSTMENT_PENDING` (WARNING), com a diferença a complementar. Qualquer outra divergência é `UNIT_PRICE_DIVERGENCE`, crítica quando a cobrança é a maior. Um teste falhou quando a origem fechava a vigência anterior, e corrigi o resolvedor para buscar a versão anterior mesmo com a janela fechada (`fix(domain)`).

**E a fórmula do deflator, que o PDF não define?**
Não inventei uma regra única. O padrão é `min(1, SLA/meta)`; LIMPEZA usa faixas e SUPORTE_TI tem piso de 0,90. Cada política tem um id versionado que vai para a memória de cálculo. Esses valores são premissas de teste documentadas em DECISIONS.md, e trocar é configuração do pack, não mudança do motor.

**O que consome saldo?**
Os movimentos SAP: fatura menos estorno. O estorno chega positivo e vira negativo no ledger, com um `CHECK` no banco garantindo o sinal. Medições não consomem saldo. O `vl_saldo_calculado` da origem é só informativo, porque reflete apenas o saldo inicial. A prorrogação estende o prazo e nunca o teto, e o CT-2002 demonstra isso (teto excedido em R$ 6.500,00).

**Fatura sem boletim?**
Ela consome saldo imediatamente, para nenhum valor sair do controle, e vira `UNREFERENCED_INVOICE`. Quando o boletim chega, a próxima ingestão marca o contrato como alterado e o reprocessamento reconcilia (teste `resolves findings when late data arrives`).

## Temporalidade

**Data efetiva vs. data de registro?**
Toda linha derivada tem a data de negócio (competência, `effective_*`/`valid_*`) e a de conhecimento (`recorded_at`/`superseded_at`). `GET /contracts/:id/state?competence=2025-06-15&knownAt=...` responde como era o contrato naquela competência, como o sistema o conhecia naquele instante. O teste e2e mostra o CT-1002 `IN_FORCE` antes da aprovação da suspensão e `SUSPENDED` depois.

**A origem sobrescreve a prorrogação. Como você não perde histórico?**
Cada versão distinta do mestre vira um `contract_snapshot` (hash), e a prorrogação vira um evento num *slot*. Quando o valor muda, o evento anterior é marcado como `superseded_at` e um novo é criado. Um índice único parcial garante um evento vigente por slot, mesmo com ingestões concorrentes.

## Concorrência e idempotência

**O que acontece com duas ingestões ao mesmo tempo?**
Cada contrato é processado numa transação que começa com `SELECT ... FOR UPDATE` na linha de `contract_balances`, que é o ponto de serialização. Os movimentos SAP são inseridos com `ON CONFLICT DO NOTHING` sobre (contrato, MIRO, fingerprint, ocorrência), e só o que é efetivamente inserido gera lançamento no ledger. O teste dispara 6 ingestões paralelas e confere 16 movimentos, 16 lançamentos e saldo igual à soma do ledger.

**E auditoria rodando durante a ingestão?**
A auditoria toma um advisory lock (para serializar auditorias do mesmo contrato) e `FOR SHARE` na mesma linha de saldo. Assim, ela espera a ingestão em andamento e bloqueia uma nova até terminar, e todas as leituras veem uma única versão do contrato. A revisão jurídica também toma o lock. Contratos diferentes seguem em paralelo.

**Por que não `SERIALIZABLE`?**
Funcionaria, mas com retries frequentes num caminho financeiro e sem me dizer onde está o conflito. Locks explícitos por contrato são previsíveis e auditáveis, e deixam a granularidade clara. Mesmo assim, o `DatabaseService.transaction` refaz a transação em caso de `40001`/`40P01`.

**Por que o MIRO não é chave?**
Porque a origem aceita várias linhas no mesmo documento, inclusive idênticas. Usar (MIRO, boletim) colapsaria duplicidades reais. No seed, o MIRO 5100000005 tem duas linhas iguais: preservo as duas e o motor acusa `BILLED_QUANTITY_EXCEEDS_MEASURED`.

## IA e governança

**Qual é o papel da IA?**
Interpretar texto jurídico e propor eventos, explicar o contrato no Q&A e redigir minutas. Ela não decide saldo, vigência, preço, valor devido, validade de cobrança nem aprova alterações. Tudo o que ela extrai fica em `ai_extractions` como `PENDING_REVIEW`. Só um usuário `LEGAL_REVIEWER` transforma propostas em `legal_events`, e isso dispara o reprocessamento determinístico.

**Como evita alucinação?**
O schema zod garante o formato e as invariantes de cada tipo. Mais importante: toda proposta precisa trazer uma citação literal, e eu verifico deterministicamente que ela existe no documento (com normalização de espaços e caixa). Proposta com citação inventada é descartada e fica registrada como descartada.

**E prompt injection?**
São três camadas. Primeiro, a estrutural: o modelo só gera propostas, e nada é aplicado sem humano. Segundo, o documento vai entre delimitadores com um token aleatório por requisição, que o texto não consegue fechar. Terceiro, heurísticas sinalizam frases típicas, e aprovar um documento sinalizado exige justificativa. O seed tem um "aditivo" malicioso de R$ 9.999.999,00 que fica bloqueado (teste `documents with prompt-injection text…`).

**Se o Gemini cair?**
Timeout por tentativa via `AbortSignal`, retry só para erros transitórios (503/429/timeout/JSON inválido) com backoff exponencial e jitter, e falha rápida em 400. Ao esgotar, a extração fica `FAILED` com o número de tentativas e pode ser reprocessada, porque o índice de dedup ignora `FAILED`. Extrações presas em `PROCESSING` são liberadas. O `/health` depende só do banco, e os testes mostram os dados financeiros respondendo com a IA fora.

**Por que não RAG ou agentes?**
O contexto de um contrato cabe no prompt com teto de caracteres, e a resposta precisa ser rastreável a documentos daquele contrato. Um banco vetorial adicionaria custo, outra fonte de erro e outra superfície de vazamento entre Regionais, sem ganho para este problema.

**Como controla custo?**
Extraio só o que tem hash novo por versão de prompt, limito tokens de entrada antes de chamar, limito o contexto do Q&A, os números entram já calculados, e há um limite de interações por usuário/hora (HTTP 429, sem afetar os endpoints determinísticos). Na estimativa do ARCHITECTURE.md, o Q&A é o maior custo, e o próximo passo é *context caching*.

## Segurança

**Como garante isolamento entre Regionais?**
No backend, em todas as consultas: o filtro por `regional_code` vem do JWT validado, nunca de parâmetro. Recurso de outra Regional responde 404, indistinguível de inexistente, para evitar enumeração e IDOR. O teste percorre 13 rotas (contratos, documentos, exceções, extrações, respostas de IA, decisão, minuta, Q&A) e prova que as respostas de IA de uma Regional não aparecem na outra. Um token assinado com outro segredo e Regional forjada é rejeitado.

**RBAC?**
Há guard global de autenticação e `RolesGuard` por rota, com segregação de funções: o auditor decide exceções, o jurídico aprova eventos e o leitor só lê. O frontend esconde ações, mas o teste prova que a API recusa (403).

**Onde fica o token no frontend?**
Num cookie `httpOnly`, `SameSite=Strict`. O navegador nunca chama a API diretamente. O Next faz as chamadas no servidor e tem um relay de streaming com lista fixa de duas rotas, para não virar proxy aberto.

## Operação e limites

**O que você não validou?**
Não fiz chamadas reais ao Gemini (sem credenciais) e não medi custos reais de nuvem. O `docker compose` completo é validado no CI pelo `scripts/compose-smoke.sh`, que inclusive pegou um bug de healthcheck com IPv6 no Alpine. Isso está escrito no README e no PROMPTS.md.

**O que faria primeiro em produção?**
Integraria o IdP corporativo, avaliaria a extração do Gemini sobre documentos anotados antes de escalar, usaria *context caching* no Q&A, faria RLS por Regional como segunda barreira e particionaria o job por contrato.
