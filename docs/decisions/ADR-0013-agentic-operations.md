# ADR-0013 — Agentic Operations: orquestrador, registro de agentes e governança humana

- **Status:** Aceito (Fase 1)
- **Data:** 28/11/2026
- **Relacionado:** [ADR-0011](ADR-0011-ia-apoio-ao-analista.md) (IA do produto), [ADR-0012](ADR-0012-agentes-de-teste-e-builder.md) (builder e agentes por papel), [plano](../agentic/IMPLEMENTATION-PLAN.md)

## Contexto

O produto pediu uma camada agêntica administrável pela web: o admin descreve em linguagem natural uma análise do projeto, um orquestrador delega a agentes especialistas, e o resultado vira recomendações que humanos aprovam, rejeitam ou adiam — com limites, rastreabilidade e, no futuro, implementação em ambiente isolado com PR para revisão.

O ADR-0011 mantém a decisão de crédito e a análise de documentos num workflow determinístico; o ADR-0012 já tem um loop de agente próprio (`runToolAgent`) e um agente único (builder) que roda dentro do processo HTTP, sem trace persistido.

## Decisão

1. **Fora do caminho do crédito.** Novo módulo `agent-ops`, sem dependência de módulos de domínio. Nenhuma ferramenta toca clientes, documentos, solicitações ou decisões.
2. **Orquestrador híbrido** (`orchestrator.ts`): o modelo **propõe** o plano (quais especialistas, com qual objetivo) e a **consolidação** (plano priorizado), ambos em saída estruturada sem ferramentas; o código **valida** (só agentes do registro, sem duplicatas, limites de tamanho; consolidação só cita achados existentes e inclui todos os CRITICAL/HIGH; vocabulário de decisão automática proibido) e tem _fallback_ determinístico para os dois. Ordem, orçamento, prazo, cancelamento e persistência são código.
3. **Agent Registry** fechado e versionado em código (5 especialistas: arquitetura, segurança, desempenho, qualidade/testes, operações). **Tool Registry** com nível de acesso por ferramenta; Fase 1: `list_dir`, `read_file`, `search_text` (busca **literal** — nenhuma regex do modelo roda no processo) e `submit_finding` (único `record`). Testes garantem que nenhum agente recebe ferramenta fora do registro.
4. **Agentes não conversam entre si.** O único contexto que passa de uma tarefa à outra são os títulos dos achados já registrados (e os títulos de recomendações rejeitadas antes), montados pelo Context Builder e marcados como dado.
5. **Runtime fora da requisição HTTP:** a API só enfileira; um worker reivindica a solicitação no Postgres (`FOR UPDATE SKIP LOCKED`) com **lease renovado por heartbeat**; lease expirado → `FAILED/interrupted`, nunca retomado. Uma solicitação ativa por vez (índice único parcial).
6. **Limites por solicitação** congelados na criação: custo (`AGENT_OPS_MAX_COST_USD`, máx. 5), tarefas (máx. 6), turnos por tarefa, prazo total; **teto diário global** (`AGENT_OPS_DAILY_BUDGET_USD`) que conta as ativas pelo teto. `runToolAgent` ganhou `shouldStop` (cancelamento cooperativo antes de cada chamada) e `deadlineAt` — opcionais, sem mudar o builder nem os agentes por papel.
7. **Rastreabilidade:** tarefas (tokens, custo, turnos, motivo de parada), trace de cada chamada de ferramenta (entrada resumida, ok, duração, tamanho da saída — nunca conteúdo de arquivo; tabela append-only), achados gravados no momento do registro, auditoria das ações humanas e do sistema.
8. **Humano no circuito em degraus:** cada achado tem decisão `PENDING/APPROVED/REJECTED/DEFERRED` com nota; aprovar **não** autoriza implementação (registrado na auditoria como `implementationAuthorized: false` e explicado na tela). Implementação, PR, merge e deploy serão degraus futuros com autorizações próprias.
9. **Dados:** o texto da solicitação é filtrado antes de qualquer chamada (CPF/CNPJ válido, e-mail, sequência longa de dígitos → 400). Agentes só leem o repositório pelo mesmo sandbox do builder.
10. **Messages API, não Agent SDK.** O loop próprio já tem limites e cache; o Agent SDK traria ferramentas de arquivo/shell que aqui seriam privilégio a restringir. Reavaliar quando houver implementação de código em sandbox (Fase 6 do plano).
11. **Permissões** `agent_ops.read`, `agent_ops.request`, `agent_ops.review`, todas do admin por ora (separadas para permitir segregação depois). `AGENT_OPS_ENABLED` vem desligado em produção, salvo configuração explícita (o código-fonte vai ao provedor).

## Consequências

- O admin opera tudo pela web: pede, acompanha (status, trace, custo), cancela e decide.
- Custo previsível e limitado; uma solicitação por vez.
- Qualidade dos achados depende do modelo (Haiku 5.5) e ainda **não foi medida com uma rodada real** (exige autorização de custo); os testes usam cliente roteirizado.
- Na Fase 1 o worker ainda roda no processo da API (com heartbeat); processo separado fica para a Fase 2.
- **Builder removido (28/11/2026):** o Agentic Operations o substitui (insights → achados com decisão humana). `RepositorySandbox` foi para `src/common/ai/repository-sandbox.ts`, só com busca literal (a busca por regex do modelo deixou de existir). `BUILDER_SOURCE_DIR` virou `AGENT_OPS_SOURCE_DIR` (o nome antigo ainda é aceito). Tabelas `builder_*` mantidas como histórico até decisão de remoção.
- **Fase 2 (28/11/2026):** worker pode rodar em processo separado (`src/worker.ts`); lease renovado por heartbeat também no worker da análise de IA; desligamento aborta a chamada em curso e espera no máximo 25 s; lease (60 s) e timeout por chamada (120 s) do Agentic Ops ficam **fixos** de propósito (detectam worker morto e limitam uma chamada; os limites da solicitação são as variáveis `AGENT_OPS_*`); `structuredCall` está em `src/common/ai`.
- **Fase 3 (28/11/2026):** ferramentas de dados **agregados** (`dataClass: aggregate`) — métricas da IA, estatísticas do próprio Agentic Ops, achados anteriores com decisão humana e resumo do relatório dos agentes por papel. Nenhuma devolve dado pessoal, conteúdo de documento ou texto livre (comentários, notas, descrições, detalhes), garantido por teste de integração com dados sensíveis semeados. Achados duplicados (desta ou de análises anteriores) são recusados por similaridade determinística.
- **Fase 4 (28/11/2026):** "Investigar mais" cria uma solicitação filha de um achado, executada pelo mesmo especialista sem chamada de planejamento. Reencontrar um achado anterior é registrado como **reaparição** (append-only) e alimenta a comparação entre execuções (novos, reapareceram, não reapareceram — este último não prova correção). Agendamento aguarda a decisão D2.
- **Fase 5 (28/11/2026):** propostas de implementação **somente texto** por um agente dedicado (fora do catálogo do orquestrador), apenas para recomendações aprovadas e validadas em código. "Autorizar implementação" é um degrau próprio (`agent_ops.authorize_implementation`), auditado com `executionStarted`/`mergeAuthorized`/`deployAuthorized` sempre falsos: nada é executado até existir a Fase 6, que exige decisões e autorização à parte.
- **Fase 6 (28/11/2026), decisões D3/D4/D6/D9 do usuário:** implementação de proposta **autorizada** por um agente no **Claude Agent SDK** (revisa a decisão 10 para este caso: aqui edição de arquivos é o necessário), com ferramentas embutidas restritas a ler/editar/buscar dentro de uma cópia `git worktree` e `canUseTool` validando cada caminho; qualquer execução de código só num **container Docker sem rede**, com o código somente leitura e as verificações fixas; resultado num **branch local** (sem push, merge ou deploy). **Segregação:** quem aprovou a recomendação não autoriza nem inicia a implementação. Dependências novas: `@anthropic-ai/claude-agent-sdk` e `zod` (par exigido pelo SDK para ferramentas próprias).
