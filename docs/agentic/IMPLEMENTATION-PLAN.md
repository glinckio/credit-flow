# Agentic Operations — Plano de implementação

- **Fonte central de verdade** da evolução agêntica do CreditFlow. Toda fase atualiza este arquivo (status, decisões, testes, riscos).
- **Criado em:** 28/11/2026, na branch `feat/parte-b` (último commit `655f8e2`).
- **Documentos relacionados:** [auditoria técnica](../architecture/AGENTIC-ARCHITECTURE-AUDIT.md), [ADR-0011](../decisions/ADR-0011-ia-apoio-ao-analista.md), [ADR-0012](../decisions/ADR-0012-agentes-de-teste-e-builder.md), [ADR-0013](../decisions/ADR-0013-agentic-operations.md) (criado na Fase 1).

Legenda de status: ✅ concluído (com evidência) · 🟡 em andamento · ⏸️ bloqueado por decisão do usuário · ⬜ não iniciado.

---

## 0. Regras invariantes (valem para todas as fases)

1. **O fluxo de crédito não muda.** Nenhum agente participa de aprovação/reprovação; `application.decide` continua humano (analista ou operador com `canDecide`; admin nunca). O pipeline determinístico do ADR-0011 permanece como está.
2. **Agentes não tocam dados de clientes.** As ferramentas da camada agêntica só leem o repositório (sandbox) e, a partir da Fase 3, agregados sem conteúdo pessoal. Nenhuma ferramenta lê `customers`, `documents`, extrações ou arquivos do storage.
3. **Toda execução tem limites**: custo (por solicitação e diário global), tempo de parede, turnos por agente, número de tarefas, ferramentas permitidas. Sem retentativa automática no código (o SDK faz no máximo 1).
4. **Humano no circuito, em degraus independentes:**
   `recomendação aprovada` ≠ `implementação autorizada` ≠ `PR aberto` ≠ `merge` ≠ `deploy`. Cada degrau exige uma autorização própria, registrada e auditada.
5. **Execuções reais pagas** (botão no painel, CLI, evals) só com autorização explícita do usuário; testes automatizados usam clientes roteirizados, sem rede e sem custo.
6. **Nada de dependência nova sem justificativa** registrada aqui ou em ADR.

---

## 1. Arquitetura atual verificada (Fase 0)

Verificado por leitura do código, não só da documentação. Detalhes completos na [auditoria](../architecture/AGENTIC-ARCHITECTURE-AUDIT.md) (a auditoria ainda diz que o builder estava sem commit; ele foi commitado em `655f8e2`).

| Camada                  | Estado real                                                                                                                                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Produto                 | Monólito modular NestJS 12 + React 19 + PostgreSQL 17 (Prisma 7). Clientes, solicitações (máquina de estados), documentos, pendências, pareceres, decisão humana, auditoria append-only, dashboard, usuários. RBAC default-deny (`AccessGuard`), CSRF, helmet. |
| IA de produto           | Workflow determinístico (ADR-0011): 1 chamada estruturada por documento + 1 chamada de narrativa, evidência verificada por código, detector de injeção, worker com fila no Postgres (`SKIP LOCKED` + lease). **Não é agente.**                                 |
| Agentes existentes      | `runToolAgent` (`apps/api/src/common/ai/tool-agent.ts`): loop próprio sobre a Messages API, limites de turnos e custo, cache de prompt. Usado pelo **builder** (insights, admin, 4 ferramentas read-only) e pelos **agentes por papel** (CLI, banco isolado).  |
| Orquestração            | Não existe orquestrador de agentes. Builder roda _fire-and-forget_ dentro do processo HTTP; agentes por papel são roteiros fixos.                                                                                                                              |
| Persistência de agentes | `builder_runs` / `builder_insights`. **Trace de ferramentas descartado.** Insights gravados só no fim.                                                                                                                                                         |
| Governança              | Insights aceitos/descartados/reabertos (admin). Sem teto diário, sem cancelamento, sem limite de tempo de parede.                                                                                                                                              |
| Provedor                | Somente Messages API (`@anthropic-ai/sdk` ^1.14), modelo fechado `claude-haiku-5-5`. Sem Agent SDK, MCP, Managed Agents.                                                                                                                                       |
| Instruções do projeto   | **Não existem `CLAUDE.md` nem `AGENTS.md`** no repositório. As regras vivem no README, `docs/` e ADRs; os comandos `.claude/commands/{builder,init-agents-tests}.md` exigem autorização a cada rodada paga.                                                    |

### 1.1 Estado do Git no início

- Branch `feat/parte-b`, 10 commits à frente de `main` (Parte B, B0–B6 + ADR-0012).
- Único item não versionado: `docs/architecture/AGENTIC-ARCHITECTURE-AUDIT.md` (auditoria, preservada e não alterada).

### 1.2 Baseline de testes (antes de qualquer alteração)

Executado em 28/11/2026 com o Postgres do `docker compose` ativo:

| Comando                              | Resultado                                                  |
| ------------------------------------ | ---------------------------------------------------------- |
| `pnpm typecheck`                     | ✅ sem erros                                               |
| `pnpm test` (unit: shared, api, web) | ✅ 474 testes (shared 273 · api 121 · web 80), 43 arquivos |
| `pnpm test:integration`              | ✅ 134 testes, 12 arquivos (Postgres real)                 |
| `pnpm lint`                          | ✅ sem erros nem avisos                                    |

E2E (Playwright) não foi executado nesta sessão (sobe API + web; ver seção 9).

---

## 2. Problemas e limitações identificados

| #   | Problema                                                                                                                                                                               | Evidência                                                  | Tratado em                                                    |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------- |
| L1  | Não há orquestrador, registro de agentes nem de ferramentas: cada agente é montado à mão.                                                                                              | `builder-agent.ts`, `agents/roles.ts`                      | Fase 1                                                        |
| L2  | Builder roda dentro da requisição/processo HTTP (_fire-and-forget_), sem fila, lease ou heartbeat; reinício marca todas as execuções WEB como falhas (inseguro com várias instâncias). | `builder.service.ts` `start`, `failInterruptedBuilderRuns` | Fase 1 (novo runtime) / Fase 2 (builder migrado)              |
| L3  | Trace de ferramentas não é persistido; insights só no fim (crash perde tudo).                                                                                                          | `builder-runner.ts`                                        | Fase 1 (novo runtime grava incrementalmente)                  |
| L4  | `search_code` executa regex fornecida pelo modelo, sem limite, no event loop da API (ReDoS).                                                                                           | `RepositorySandbox.search`                                 | Fase 1 (nova ferramenta usa busca literal) / Fase 2 (builder) |
| L5  | Sem teto de gasto global/diário; sem cancelamento; sem limite de tempo total do loop.                                                                                                  | `tool-agent.ts`, `ai-analysis.service.ts`                  | Fase 1 (Agentic Ops) / Fase 2 (demais)                        |
| L6  | Builder habilitado em produção por padrão (envia código ao provedor).                                                                                                                  | ADR-0012 §4                                                | Fase 2 (decisão D1)                                           |
| L7  | PII aos provedores protegida só por política ("dados sintéticos").                                                                                                                     | ADR-0011 §13                                               | Fase 2 (decisão D1)                                           |
| L8  | Lease do worker de IA nunca renovado.                                                                                                                                                  | `ai-analysis.worker.ts`                                    | Fase 2                                                        |
| L9  | Agentes não enxergam comportamento real (métricas, feedback, relatórios dos agentes por papel).                                                                                        | Auditoria §8                                               | Fase 3                                                        |
| L10 | Sem `CLAUDE.md`/`AGENTS.md`: regras para agentes de desenvolvimento espalhadas.                                                                                                        | raiz do repo                                               | Fase 2                                                        |

---

## 3. Arquitetura agêntica proposta

```mermaid
flowchart TB
  subgraph Web["Painel Agentic Operations (admin)"]
    REQ[Nova solicitação<br/>linguagem natural]
    HIST[Histórico / detalhe / trace]
    REC[Recomendações<br/>aprovar · rejeitar · adiar]
    DASH[Visão geral: custos, execuções]
  end
  subgraph API["API NestJS — módulo agent-ops"]
    CTRL[AgentOpsController<br/>permissões agent_ops.*]
    SVC[AgentOpsService<br/>governança: validação do pedido,<br/>teto por pedido e diário, cancelamento]
  end
  subgraph Runtime["Agent Runtime (worker, fora do ciclo HTTP)"]
    WK[AgentOpsWorker<br/>fila Postgres SKIP LOCKED<br/>lease + heartbeat]
    ORC[Orchestrator<br/>planejar → delegar → consolidar]
    AR[Agent Registry<br/>agentes, versões, ferramentas]
    TR[Tool Registry<br/>ferramentas, nível de acesso]
    CTX[Context Builder<br/>contexto mínimo por tarefa]
    LOOP[runToolAgent<br/>turnos · custo · prazo · cancelamento]
  end
  DB[(PostgreSQL<br/>agent_requests · agent_tasks<br/>agent_tool_calls · agent_findings · audit)]
  REPO[(Repositório<br/>sandbox somente leitura)]
  LLM[Anthropic Messages API]

  REQ & HIST & REC & DASH --> CTRL --> SVC --> DB
  WK --> DB
  WK --> ORC
  ORC --> AR & CTX
  ORC -->|plano / consolidação<br/>saída estruturada validada| LLM
  ORC -->|tarefa por especialista| LOOP
  LOOP --> TR -->|list / read / search literal| REPO
  LOOP -->|submit_finding| DB
  LOOP --> LLM
```

### 3.1 Componentes

| Componente               | Responsabilidade                                                                                                                                                                                                                                                                                                                    | Implementação                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **Orchestrator**         | Recebe a solicitação; pede ao modelo um **plano** (quais especialistas, com qual objetivo) em saída estruturada validada por código; executa as tarefas em sequência com orçamento dividido; consolida os achados num plano priorizado (saída estruturada validada; _fallback_ determinístico). Nunca deixa um agente chamar outro. | `apps/api/src/modules/agent-ops/orchestrator.ts`          |
| **Agent Registry**       | Catálogo versionado em código: chave, nome, descrição, capacidades, ferramentas permitidas, prompt de sistema, esforço. Validado em teste (toda ferramenta existe; nenhuma é de escrita fora do próprio registro de achados).                                                                                                       | `agent-registry.ts`                                       |
| **Specialized Agents**   | `architecture`, `security`, `performance`, `quality` (qualidade e testes), `operations` (observabilidade, configuração, resiliência, custo de IA).                                                                                                                                                                                  | `agent-registry.ts`                                       |
| **Tool Registry**        | Ferramentas com nível de acesso (`read` / `record`) e descrição; um agente recebe só as que o registro lista. Fase 1: `list_dir`, `read_file`, `search_text` (literal, sem regex do modelo), `submit_finding`.                                                                                                                      | `tool-registry.ts`                                        |
| **Agent Runtime**        | Worker com fila no Postgres (`FOR UPDATE SKIP LOCKED`), lease com **heartbeat**, recuperação de execuções interrompidas. A requisição HTTP só enfileira. Na Fase 2 ganha entrypoint de processo separado.                                                                                                                           | `agent-ops.worker.ts`                                     |
| **Execution Management** | Estados `QUEUED → PLANNING → RUNNING → CONSOLIDATING → SUCCEEDED/PARTIAL/FAILED/CANCELLED`; tarefas `PENDING → RUNNING → SUCCEEDED/FAILED/SKIPPED/CANCELLED`; limites de custo, prazo, turnos; cancelamento cooperativo checado antes de cada turno.                                                                                | worker + `runToolAgent` (novos `shouldStop`/`deadlineAt`) |
| **Context Management**   | Cada tarefa recebe: objetivo, a solicitação (marcada como dado), visão geral fixa do projeto e títulos de achados já registrados (para não repetir). Nada de histórico de outras tarefas nem dados de clientes.                                                                                                                     | `context.ts`                                              |
| **Observability**        | Por solicitação/tarefa: tokens, custo estimado, turnos, duração, motivo de parada, erro; trace de cada chamada de ferramenta (nome, entrada resumida, ok/erro, duração, tamanho da saída); visão geral agregada.                                                                                                                    | tabelas `agent_*` + `GET /agent-ops/overview`             |
| **Human-in-the-loop**    | Cada achado tem decisão `PENDING/APPROVED/REJECTED/DEFERRED` com nota, autor e data; auditada. Aprovar **não** autoriza implementação (texto explícito na tela e no contrato).                                                                                                                                                      | `AgentOpsService.decide`                                  |

### 3.2 Messages API vs. Claude Agent SDK — decisão

**Continuar na Messages API com o loop próprio (`runToolAgent`).** Motivos verificados:

- O loop já tem o que a governança exige: limites de turnos e custo, cache de prompt, erros como `tool_result`, nenhuma ferramenta embutida. Faltavam cancelamento e prazo — dezenas de linhas, adicionadas na Fase 1.
- O Agent SDK traz o _harness_ do Claude Code (ferramentas de arquivo, shell, subprocesso). Para análise somente leitura isso é privilégio a mais para restringir, não a menos para construir — o mesmo motivo do ADR-0011 §2 e ADR-0012 §1.
- Sem dependência nova.

**Reavaliar na Fase 6** (implementação de código em ambiente isolado): aí ferramentas de edição/shell num sandbox descartável são exatamente o necessário, e o Agent SDK (ou Managed Agents, que já entrega sandbox hospedado) passa a ser candidato natural. Decisão pendente D4.

### 3.3 Por que um orquestrador híbrido (modelo planeja, código governa)

- O **plano** precisa entender a linguagem natural do pedido → chamada de modelo com saída estruturada (`json_schema`), sem ferramentas. O código valida: agente existe, sem duplicatas, objetivo com tamanho mínimo/máximo, no máximo `AGENT_OPS_MAX_TASKS`. Plano inválido ou falha do provedor → **plano determinístico** (todos os especialistas cujas palavras-chave aparecem no pedido; senão, todos até o limite).
- A **execução** é código: ordem, orçamento, prazo, cancelamento, persistência. Agentes não conversam entre si; o único canal entre tarefas é o banco (títulos de achados anteriores), montado pelo Context Builder.
- A **consolidação** é outra chamada estruturada que só pode referenciar achados existentes; validação em código (refs válidas, todo achado CRITICAL/HIGH presente). Falhou → ordenação determinística por severidade.

---

## 4. Estratégia de migração

1. **Aditiva.** Novo módulo `agent-ops`, novas tabelas, novas rotas, nova permissão, nova área web. Nada existente é alterado na Fase 1, exceto extensões compatíveis em `runToolAgent` (parâmetros opcionais) e acréscimos à matriz de permissões do admin.
2. **Builder removido (28/11/2026, a pedido do produto):** o Agentic Operations cobre o mesmo uso com orquestração, trace e decisão humana. A página `/admin/insights` redireciona para `/admin/agentic`; tabelas `builder_*` mantidas como histórico.
3. **Agentes por papel** continuam como ferramenta de CLI; na Fase 3 seus relatórios viram contexto (somente leitura) para os agentes.
4. **Desligável:** `AGENT_OPS_ENABLED=false` remove o worker e faz as rotas de execução responderem 503; leitura do histórico continua.

---

## 5. Fases

### Fase 0 — Auditoria e baseline ✅

- **Entregas:** auditoria (`docs/architecture/AGENTIC-ARCHITECTURE-AUDIT.md`), este plano, baseline de testes.
- **Critério de conclusão:** plano escrito; baseline registrada (seção 9).

### Fase 1 — Fundação + primeira entrega de Agentic Operations (somente análise) ✅

- **Depende de:** Fase 0.
- **Backend**
  - [x] Contratos em `packages/shared/src/agent-ops.ts` (enums, limites, tipos de resposta, validação do texto do pedido contra dados pessoais).
  - [x] Permissões `agent_ops.read`, `agent_ops.request`, `agent_ops.review` (admin).
  - [x] Migration: `agent_requests`, `agent_tasks`, `agent_tool_calls`, `agent_findings` + índice parcial "uma solicitação ativa" + CHECKs.
  - [x] `runToolAgent`: `shouldStop` (cancelamento), `deadlineAt` (prazo), `durationMs` no trace — opcionais, compatíveis.
  - [x] Tool Registry (busca literal, sandbox reaproveitado) e Agent Registry (5 especialistas).
  - [x] Orchestrator (planejar → delegar → consolidar) com _fallbacks_ determinísticos.
  - [x] Worker com fila, lease + heartbeat, recuperação de interrompidas, cancelamento cooperativo.
  - [x] Service + controller: criar solicitação (validação, teto por pedido e diário, uma ativa), listar, detalhar (tarefas, trace, achados, plano), cancelar, decidir achado, visão geral, catálogo de agentes, configuração.
  - [x] Variáveis de ambiente validadas (`AGENT_OPS_*`).
  - [x] Auditoria: `agent_ops.request_created`, `.request_cancel_requested`, `.request_completed`, `.request_failed`, `.request_cancelled`, `.finding_decided`.
- **Frontend**
  - [x] Área "Agentic Operations" (`/admin/agentic`): visão geral, nova solicitação (com teto de custo e confirmação), histórico, catálogo de agentes.
  - [x] Detalhe da solicitação: plano do orquestrador, tarefas com trace, relatório priorizado, achados com aprovar/rejeitar/adiar.
  - [x] Recomendações (todas as solicitações, filtro por decisão).
- **Testes de aceitação**
  - Unit: validação do pedido (PII), registros (ferramentas existem, nenhuma de escrita), validação de plano e de consolidação, _fallbacks_, busca literal, `runToolAgent` com cancelamento e prazo.
  - Integração (Postgres real, cliente roteirizado): admin cria pedido → worker planeja, delega 2 especialistas, grava trace e achados, consolida → SUCCEEDED; analista/operador recebem 403; pedido com CPF válido → 400; segunda solicitação ativa → 409; teto diário → 409; cancelamento → CANCELLED sem novas chamadas; decisão de achado auditada; provedor falhando no plano → plano determinístico; lease expirado → FAILED/interrupted; desabilitado → 503.
  - Web: página principal (lista, criação com confirmação), detalhe (tarefas, decisões), recomendações.
  - Regressão: toda a suíte existente verde (typecheck, lint, unit, integração).
- **Critério de conclusão:** todos os itens acima com testes verdes e evidência na seção 9. **Uma rodada real paga não é exigida para concluir** (exige autorização — D5); sem ela, a qualidade dos agentes reais fica "não medida".

### Fase 2 — Runtime isolado e endurecimento ✅

- **Depende de:** Fase 1 concluída. Itens que dependem de decisão (D1, D8) foram separados e não bloqueiam a conclusão.
- [x] Processo de worker separado: `apps/api/src/worker.ts` (mesmo `AppModule`, sem servidor HTTP; `pnpm dev:worker`, `start:worker`). Implantação: API com `AI_WORKER_POLL_MS=0` e `AGENT_OPS_WORKER_POLL_MS=0`; worker com os padrões. Vários workers podem rodar juntos.
- [x] Builder **removido** em vez de migrado (decisão do produto, 28/11/2026): módulo, CLI `/builder`, página (redireciona para `/admin/agentic`), permissão `builder.manage` e `BUILDER_MAX_*`. Fecha L2, L3, L4 e L6. Tabelas `builder_*` mantidas — remoção pendente (D7).
- [x] Lease com heartbeat compartilhado (`src/common/background.ts`) no worker da análise de IA (L8) e no do Agentic Ops.
- [ ] ⏸️ (D8) Teto diário também para a análise de IA (L5) — muda o fluxo do analista (a análise automática deixaria de rodar ao atingir o teto); decisão de produto.
- [x] Achados aprovados da 1ª análise real: **F1** expurgo de retenção independente do polling (`AI_RETENTION_PURGE_ENABLED`, padrão ligado); **F2** expurgo idempotente entre processos (reivindica com `purged_at IS NULL`, uma auditoria por execução); **F3** desligamento com `AbortSignal` até o modelo e espera limitada a 25 s nos dois workers (Agentic Ops termina como `FAILED/shutdown` mantendo achados); **F4** listas de status centralizadas em `@creditflow/shared` (teste confere o índice do banco), lease e timeout por chamada fixos por decisão (ADR-0013).
- [x] Especialistas recebem aviso único quando restam ≤ 3 turnos ou orçamento para < 3 chamadas ("registre agora") — corrige a falha do agente de segurança na 1ª análise real (25 turnos lendo, nenhum achado). Prompts `*-v2` calibram severidade ao volume atual (piloto).
- [ ] ⏸️ (D1) Trava técnica de dados para a IA do produto em produção (L7). L6 resolvido: builder removido; Agentic Ops nasce desligado em produção (`AGENT_OPS_ENABLED`).
- [x] `CLAUDE.md`/`AGENTS.md` com as regras invariantes (L10) — feito em 28/11/2026.
- [x] `RepositorySandbox` movido para `src/common/ai/repository-sandbox.ts` (só busca literal).
- [x] `structuredCall` movido para `src/common/ai/structured-call.ts` (tipos reexportados pelo pipeline de crédito; impressão digital dos requests do eval inalterada — gate verde).
- **Aceite:** ✅ duas instâncias Nest no mesmo banco disputando a fila executam a solicitação uma única vez; ✅ renovação do lease (teste do helper com relógio falso); ✅ expurgo paralelo audita uma vez; ✅ desligamento no meio da execução; ✅ suíte completa verde (seção 9).

### Fase 3 — Agentes com dados operacionais (somente agregados) ✅

- **Depende de:** Fase 2.
- [x] Classificação de dados por ferramenta (`dataClass: code | aggregate`; não existe classe "personal") e teste que exige uma classe permitida para toda ferramenta.
- [x] Ferramentas read-only novas (`AgentDataService`): `get_ai_metrics` (mesmos agregados de "Métricas da IA": status, custo, latência, documentos, alertas de injeção, taxa de correção por assunto, versões), `get_agent_ops_stats` (por agente: tarefas, motivos de parada, turnos, custo, achados; decisões), `get_previous_findings` (título, severidade, categoria, arquivos e decisão humana — sem descrição, evidência nem nota), `get_role_agent_report` (último relatório dos agentes por papel: nomes das verificações e ok/falha, sem detalhes nem relatos).
- [x] Ferramentas por agente: todos recebem `get_previous_findings`; segurança e desempenho, `get_ai_metrics`; qualidade, + relatório dos agentes por papel; operações, todas. Prompts `*-v3` (regra 11: usar os agregados como evidência e consultar achados anteriores).
- [x] Contexto inclui títulos aprovados e adiados (não repetir), além dos rejeitados.
- [x] Deduplicação determinística (`dedup.ts`): título parecido (Jaccard ≥ 0,6 com mesmo arquivo ou categoria, ou ≥ 0,85) com qualquer achado desta ou de análises anteriores é recusado; o agente recebe a referência e a decisão humana.
- [x] Baseline do eval: já legível pelo `read_file` (`apps/api/evals/baseline.json`); sem ferramenta própria.
- [x] Painel: catálogo distingue ferramentas de código (contorno) e de dados agregados (preenchido).
- **Aceite:** ✅ teste de integração semeia cliente, CPF, e-mail, endereço, nome de arquivo, valores extraídos, comentário do analista, nota de decisão, descrição de achado e detalhe do relatório dos agentes — nenhum aparece nas saídas das ferramentas agregadas; ✅ duplicata recusada no fluxo do orquestrador; ✅ testes unitários de similaridade (acentos, palavras vazias, falsos positivos). Evals com modelo real de deduplicação: não feitos (exigem rodada paga).

### Fase 4 — Investigação aprofundada e acompanhamento ✅ (agendamento ⏸️ D2)

- [x] **"Investigar mais"** (`POST /agent-ops/findings/:id/investigate`, pergunta opcional): nova solicitação ligada ao achado (`parent_finding_id`), executada pelo especialista que o registrou, **sem chamada de planejamento** (plano determinístico), com o achado de origem no contexto (marcado como dado). Mesmo governo: texto filtrado, tetos, uma ativa por vez, permissão `agent_ops.request`. O achado de origem não conta como duplicata do próprio aprofundamento.
- [x] **Reaparições**: quando um agente encontra de novo um achado anterior (recusado como duplicata), grava-se `agent_finding_recurrences` (append-only). Uma execução que só reencontra problemas conhecidos termina com sucesso, não como `no-findings`.
- [x] **Comparação entre execuções** no detalhe: novos · reapareceram (com a decisão humana) · não reapareceram desde a execução anterior (só de especialistas que rodaram de novo; explicitamente "não prova correção"). Cada recomendação mostra "Reapareceu em N análises" — sinal de que algo aprovado ainda não foi resolvido.
- [ ] ⏸️ (D2) Execuções agendadas com orçamento mensal.
- **Aceite:** ✅ integração (aprofundamento sem planejador, com contexto do achado, 409 com outra ativa; comparação com reaparição, não-reaparição e contagem; trigger append-only); ✅ web (confirmação antes de enviar, pergunta opcional, botão oculto sem permissão, card de comparação, selo de reaparições); ✅ unidade (plano de aprofundamento).

### Fase 5 — Propostas de implementação (sem executar) ✅

- [x] Agente **planejador de implementação** (`implementation-planner-v1`): fora do catálogo do orquestrador (nunca escolhido por um pedido em linguagem natural), só leitura de código + `get_previous_findings` + `submit_proposal` (record, texto). Prompt próprio: somente texto, conteúdo é dado, não automatizar crédito/merge/deploy, não desligar controles, não tocar segredos.
- [x] `POST /agent-ops/findings/:id/propose` (`agent_ops.request`): só para recomendação **APPROVED** (409 `finding-not-approved`) e sem outra proposta aberta ou autorizada (409 `proposal-exists`; recusada pode ser refeita). Solicitação com `purpose = PROPOSAL`, sem chamada de planejamento nem de consolidação.
- [x] Validação da proposta em código: arquivos existentes (ou novos em pasta existente), sem `..`, sem `.env`/chaves/segredos; ≥ 2 passos, ≥ 1 teste, ≥ 1 risco, rollback, esforço S/M/L; texto que automatize decisão de crédito, merge, deploy ou desligue auditoria/autenticação/CSRF é recusado.
- [x] Novo degrau **"autorizar implementação"**: `PATCH /agent-ops/proposals/:id` com permissão própria `agent_ops.authorize_implementation` (admin), separada de `agent_ops.review`. Exige a recomendação ainda aprovada. Auditoria `agent_ops.implementation_decided` com `implementationAuthorized`, `executionStarted: false`, `mergeAuthorized: false`, `deployAuthorized: false`. **Não executa nada.**
- [x] Painel: "Gerar proposta de implementação" (só em aprovadas, com confirmação de custo), selo do status da proposta no card, card da proposta (arquivos, passos, testes, riscos, rollback) com autorizar/recusar/reabrir e aviso de que nada é executado.
- [x] Migration `agent_ops_proposals` (`purpose` com CHECK de coerência com o achado de origem; `agent_implementation_proposals` com CHECK de decisão).
- **Aceite:** ✅ permissões (analista 403 ao autorizar; botão oculto sem permissão), ✅ separação dos degraus (proposta só para aprovada; autorização separada e bloqueada se a recomendação deixar de estar aprovada; auditoria sem merge/deploy), ✅ planejador nunca oferecido ao orquestrador, ✅ validação da proposta.

### Fase 6 — Implementação em ambiente isolado (branch local) ✅

- **Decisões do usuário (28/11/2026):** **D3 = container Docker**, **D4 = Claude Agent SDK**, **D6 = branch local, sem GitHub** (o usuário abre o PR), **D9 = outra pessoa** (quem aprovou a recomendação não autoriza nem inicia a implementação).
- [x] `POST /agent-ops/proposals/:id/implement` (nova permissão `agent_ops.execute_implementation`): só proposta **AUTHORIZED**, recomendação ainda aprovada, iniciada por quem **não** aprovou a recomendação (403 `segregation-required`); uma implementação ativa por proposta (índice parcial); mesmos tetos de custo e prazo.
- [x] D9 também no degrau anterior: quem aprovou a recomendação não pode autorizar a implementação.
- [x] **Cópia isolada:** `git worktree` num branch novo `agent/impl-<ref>-<id>` a partir do HEAD, em `var/agent-worktrees`; hooks do git desligados (nada do repositório roda no host); commit feito pelo código com autor "CreditFlow Agentic Ops"; cópia removida; **nenhum push, fetch, merge ou deploy**. Sem alterações → branch descartado.
- [x] **Agente (Claude Agent SDK 0.3.332):** ferramentas embutidas só `Read/Edit/Write/Glob/Grep` (sem Bash, web ou subagentes); `canUseTool` libera apenas caminhos dentro da cópia (escrita nunca em `.git`, `.github`, `.claude`, `infra`, `var`, dependências ou segredos); `settingSources: []`, sessão não persistida, ambiente mínimo (só PATH/HOME/… e a chave do modelo — sem `DATABASE_URL`); limites de turnos, US$ (`maxBudgetUsd`), prazo e cancelamento (`abortController`). Toda chamada de ferramenta, permitida ou negada, vai para o trace.
- [x] **Sandbox Docker** (`infra/agent-sandbox/Dockerfile`, `pnpm --filter @creditflow/api sandbox:build`): dependências instaladas na imagem (único momento com rede); em execução `--network none`, `--cap-drop ALL`, `no-new-privileges`, usuário sem privilégio, CPU/memória/processos limitados, código montado **somente leitura** e copiado para dentro; só as verificações fixas (`typecheck`, `lint`, `unit-tests`, `format`); lockfile diferente do da imagem → falha de preparação (agentes não mudam dependências).
- [x] O agente usa `run_checks` (ferramenta MCP própria → sandbox) durante o trabalho; ao final, **o código** roda todas as verificações de novo e grava o resultado — a palavra do agente não conta.
- [x] Resultados: `SUCCEEDED` (branch + verificações ok), `CHECKS_FAILED` (branch mantido para inspeção), `NO_CHANGES`, `FAILED`. Auditoria `agent_ops.implementation_started` / `implementation_finished` com `pushed/merged/deployed = false`.
- [x] Painel: "Implementar num branch local" (com confirmação explicando sandbox e branch local, desabilitado se o sandbox estiver indisponível), card da implementação (branch, commit, verificações com saída das falhas, diff), selo da última implementação na proposta.
- **Aceite:** ✅ integração com git real (repositório temporário) e sandbox/agente simulados: segregação D9 nos dois degraus, permissão, uma ativa por proposta, branch local com commit, checkout intacto, sem remoto, worktree removido, trace com tentativa negada, verificação final pelo código, `CHECKS_FAILED` mantém branch, `NO_CHANGES` descarta; ✅ unidade (política de ferramentas, ambiente sem segredos, script do sandbox, workspace git); ✅ smoke do **sandbox real** (ver registro). **Rodada real do agente: não feita** (paga — exige sua autorização).
- **Fora de escopo (decisão D6):** abrir PR no GitHub. Exigirá credencial de escopo mínimo e nova autorização.

---

## 6. Alterações por camada (Fase 1)

| Camada | Alteração                                                                                                                                                                                                                    |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Banco  | Migration `agent_ops`: 5 enums, 4 tabelas, índice parcial de uma solicitação ativa, CHECKs (finalizada tem `finished_at`; falha tem `error_code`; custo ≥ 0). Nenhuma tabela existente alterada além das relações em `User`. |
| Shared | `agent-ops.ts` (enums espelhados no Prisma e checados em teste, tipos de resposta, limites, `screenAgentRequestText`), permissões novas.                                                                                     |
| API    | Módulo `agent-ops` (controller, service, worker, orchestrator, registries, context, consolidation); extensões opcionais em `runToolAgent`; `env.ts` com `AGENT_OPS_*`; `.env.example`.                                       |
| Web    | `features/agent-ops/*` (3 páginas), rotas e item de navegação.                                                                                                                                                               |
| Docs   | ADR-0013, este plano, `security.md` (seção Agentic Ops).                                                                                                                                                                     |

## 7. Segurança e permissões

| Ameaça / requisito                                   | Controle                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Agente decidir crédito                               | Nenhuma ferramenta toca solicitações/decisões; agentes não têm sessão de usuário; prompts proíbem recomendar aprovação automática.                                                                                                                                                                                 |
| Dados de clientes ao modelo                          | Ferramentas só leem o repositório (sandbox esconde `.env*`, chaves, `var/`, storage, `.git`); o texto do pedido é rejeitado se contiver CPF/CNPJ válido, e-mail ou sequência longa de dígitos.                                                                                                                     |
| Prompt injection (arquivos do repo, texto do pedido) | Conteúdo marcado como dado nos prompts; ferramentas somente leitura; saídas estruturadas validadas por código; o plano só pode escolher agentes do registro; achados só referenciam arquivos existentes; consolidação só referencia achados existentes. Pior caso: achado enganoso — filtrado pela revisão humana. |
| ReDoS / travar a API                                 | Ferramenta nova usa busca literal; limites de tamanho de arquivo e de resultados.                                                                                                                                                                                                                                  |
| Custo descontrolado                                  | Teto por solicitação (`AGENT_OPS_MAX_COST_USD`, máx. 5), teto diário global (`AGENT_OPS_DAILY_BUDGET_USD`), uma solicitação ativa por vez, turnos por tarefa, prazo total.                                                                                                                                         |
| Escalada de privilégio entre agentes                 | Agentes não se chamam; cada tarefa recebe só as ferramentas do registro; o orquestrador é código.                                                                                                                                                                                                                  |
| Rastreabilidade                                      | Trace de ferramentas, custos e decisões persistidos; auditoria transacional das ações humanas e de sistema.                                                                                                                                                                                                        |
| Permissões                                           | `agent_ops.read` (ver), `agent_ops.request` (criar/cancelar), `agent_ops.review` (decidir achados) — hoje todas do admin, separadas para permitir segregação futura.                                                                                                                                               |

## 8. Riscos e decisões pendentes

| ID  | Decisão / risco                                                                                                                                                                                                                                             | Quem decide     | Bloqueia                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ---------------------------------------------- |
| D1  | ✅ Decidido (30/11/2026): trava técnica — em produção, `AI_PROVIDER=anthropic` é recusado na inicialização sem `AI_PRODUCTION_DATA_APPROVED=true` (contrato do provedor e política de dados aprovados). Agentic Ops segue desligado em produção por padrão. | Usuário         | —                                              |
| D2  | ✅ Decidido (30/11/2026): sem agendamento por ora — rodadas automáticas cobrariam sem aprovação a cada vez, contra a regra de autorizar toda rodada paga. Tetos atuais mantidos (US$ 0,50 por pedido, US$ 2,00 por dia).                                    | Usuário         | —                                              |
| D3  | ✅ Decidido (28/11/2026): container Docker sem rede.                                                                                                                                                                                                        | Usuário         | —                                              |
| D4  | ✅ Decidido (28/11/2026): Claude Agent SDK, com ferramentas restritas e sandbox para execução.                                                                                                                                                              | Usuário         | —                                              |
| D5  | **Autorizar uma rodada real paga** de Agentic Operations para medir a qualidade dos especialistas (teto sugerido: US$ 0,50).                                                                                                                                | Usuário (custo) | Medição de qualidade da Fase 1 (não a entrega) |
| D8  | ✅ Decidido (30/11/2026): não aplicar no piloto; só o teto por execução (custo ~US$ 0,001 por documento).                                                                                                                                                   | Usuário         | —                                              |
| D9  | ✅ Decidido (28/11/2026): outra pessoa — quem aprovou a recomendação não autoriza nem inicia a implementação.                                                                                                                                               | Usuário         | —                                              |
| D7  | ✅ Decidido (30/11/2026): manter as tabelas `builder_*` como histórico.                                                                                                                                                                                     | Usuário         | —                                              |
| D6  | ✅ Decidido (28/11/2026): branch local, sem credenciais GitHub. Revisitado em 30/11/2026: esperar implementações reais antes de considerar PR automático (só rascunho, token restrito).                                                                     | Usuário         | —                                              |
| R1  | Qualidade dos achados do Haiku 5.5 em análise ampla pode ser rasa/repetitiva. Mitigação: objetivos focados por especialista, dedup, revisão humana; medir com D5.                                                                                           | —               | —                                              |
| R2  | ~~Worker no processo da API~~ — resolvido na Fase 2 (processo separado opcional; padrão continua em processo para não mudar o `pnpm dev`).                                                                                                                  | —               | —                                              |
| R3  | ~~`structuredCall` em `ai-analysis/provider`~~ — movido para `src/common/ai` na Fase 2.                                                                                                                                                                     | —               | —                                              |

---

## 9. Registro de execução

_(atualizado ao fim de cada fase)_

### 28/11/2026 — Fase 0 e Fase 1

**Decisões tomadas:** ver [ADR-0013](../decisions/ADR-0013-agentic-operations.md) (orquestrador híbrido; registros fechados; runtime com fila + heartbeat; limites por solicitação e diário; busca literal; aprovação ≠ implementação; Messages API mantida; Agentic Ops desligado em produção por padrão).

**Entregue (backend):**

| Item                                                                                                                                      | Arquivo                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Contratos, limites, filtro de dados pessoais do pedido                                                                                    | `packages/shared/src/agent-ops.ts`                                                  |
| Permissões `agent_ops.read/request/review` (admin)                                                                                        | `packages/shared/src/permissions.ts`                                                |
| Migration (4 tabelas, 5 enums, índice de solicitação ativa única, CHECKs, trace append-only)                                              | `apps/api/prisma/migrations/20261128200110_agent_ops/`                              |
| `runToolAgent`: `shouldStop`, `deadlineAt`, `requestTimeoutMs`, `outputChars`/`durationMs` no trace (opcionais)                           | `apps/api/src/common/ai/tool-agent.ts`                                              |
| Busca literal no sandbox (`searchText`) — aditivo; `search` do builder inalterado                                                         | `apps/api/src/modules/builder/builder-agent.ts`                                     |
| Agent Registry (5 especialistas), Tool Registry (4 ferramentas), Context Builder, planejamento e consolidação com validação e _fallbacks_ | `apps/api/src/modules/agent-ops/{agent-registry,tool-registry,context,planning}.ts` |
| Orchestrator (planejar → delegar → consolidar)                                                                                            | `apps/api/src/modules/agent-ops/orchestrator.ts`                                    |
| Runtime (fila `SKIP LOCKED`, lease 60 s + heartbeat 20 s, interrompidas → `FAILED/interrupted`)                                           | `apps/api/src/modules/agent-ops/agent-ops.worker.ts`                                |
| Governança + API REST (`/agent-ops/config, overview, agents, tools, requests, requests/:id, requests/:id/cancel, findings, findings/:id`) | `agent-ops.service.ts`, `agent-ops.controller.ts`, `agent-ops.settings.ts`          |
| Variáveis `AGENT_OPS_*` validadas                                                                                                         | `apps/api/src/config/env.ts`, `.env.example`                                        |

**Entregue (frontend):** área **Agentic Operations** no menu do admin — `/admin/agentic` (visão geral, nova solicitação com confirmação do teto, histórico, catálogo de agentes), `/admin/agentic/solicitacoes/:id` (plano do orquestrador, tarefas com rastro de ferramentas, plano priorizado, achados com aprovar/rejeitar/adiar/reabrir + nota, cancelar), `/admin/agentic/recomendacoes` (filtros por decisão e severidade). Código em `apps/web/src/features/agent-ops/`.

**Documentação:** ADR-0013, `docs/security.md`, `AGENTS.md`, `CLAUDE.md`, este plano.

**Testes executados (28/11/2026):**

| Comando                 | Antes                   | Depois                                                                                                                                            |
| ----------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`        | ✅                      | ✅                                                                                                                                                |
| `pnpm lint`             | ✅ 0 avisos             | ✅ 0 avisos                                                                                                                                       |
| `pnpm test`             | ✅ 474 (273 · 121 · 80) | ✅ 515 (shared 289 · api 140 · web 86)                                                                                                            |
| `pnpm test:integration` | ✅ 134                  | ✅ 143 (13 arquivos)                                                                                                                              |
| `pnpm build`            | —                       | ✅                                                                                                                                                |
| `pnpm format:check`     | —                       | ⚠️ falha só em `docs/architecture/AGENTIC-ARCHITECTURE-AUDIT.md` (arquivo pré-existente, não versionado, não alterado por decisão de preservação) |
| E2E (Playwright)        | não executado           | não executado (exige subir API + web; nenhuma tela do fluxo principal foi alterada)                                                               |

Novos testes: shared (filtro de CPF/CNPJ/e-mail/números; matriz de permissões), API unit (registros, busca literal contra regex patológica, validação de achado/plano/relatório, _fallbacks_, contexto, cancelamento/prazo do loop, env), integração (fluxo completo com cliente roteirizado: plano → 2 especialistas → trace → achados → consolidação → decisão auditada; somente admin; pedido com CPF → 400 antes de qualquer chamada; uma ativa → 409; cancelar na fila; teto diário → 409; provedor fora → plano e relatório determinísticos; sem achados → `FAILED/no-findings`; cancelamento no meio → para antes da próxima chamada; lease expirado → `FAILED/interrupted`; sem chave → 503; trace append-only; paridade de enums), web (visão geral, envio só após confirmação, indisponível, 403 para analista, detalhe com trace e aprovação, recomendações com filtros).

**Smoke no ambiente de desenvolvimento** (API real, banco de dev, sem chamada paga): login admin → `config` disponível (modelo `claude-haiku-5-5`, teto US$ 0,50, diário US$ 2,00), `agents` 5, `tools` 4, `overview`/`requests`/`findings` vazios; `POST /requests` com CPF → 400.

**Não verificado:** qualidade real dos especialistas (nenhuma rodada paga foi feita — decisão D5); navegação visual autenticada no navegador (telas cobertas por testes de componente).

**Riscos para a Fase 2:** (o risco do `BuilderModule` no worker separado deixou de existir com a remoção do builder); o heartbeat do worker de IA mexe no pipeline do ADR-0011 e precisa de teste de dois workers; migrar o builder muda uma tela existente (paridade e redirecionamento).

### 28/11/2026 — Remoção do builder (Fase 2, parcial)

Pedido do produto: o Agentic Operations substitui os "Insights do Builder".

- Removidos: `apps/api/src/modules/builder/`, `apps/api/agents/run-builder.ts` e o script `builder:run`, `.claude/commands/builder.md`, `apps/web/src/features/builder/`, `packages/shared/src/builder.ts`, permissão `builder.manage`, variáveis `BUILDER_MAX_COST_USD`/`BUILDER_MAX_TURNS`.
- Movido: `RepositorySandbox` → `apps/api/src/common/ai/repository-sandbox.ts` (sem a busca por regex).
- Renomeado: `BUILDER_SOURCE_DIR` → `AGENT_OPS_SOURCE_DIR` (alias antigo aceito).
- `/admin/insights` redireciona para `/admin/agentic`.
- **Mantido:** tabelas e enums `builder_*` no banco (histórico, sem código usando); paridade de enums testada como legado. Remoção = decisão D7.

### 28/11/2026 — Fase 2 (runtime isolado e endurecimento) ✅

**Evidência da 1ª análise real** (`117d5ac5…`, autorizada pelo usuário pela tela, US$ 0,072, 4 min, PARTIAL): 9 achados conferidos no código e reais; o especialista de segurança estourou 25 turnos sem registrar nada; severidade de desempenho exagerada para o volume do piloto. Achados F1–F4 tratados nesta fase; F5–F9 sugeridos para adiar.

**Entregue:** worker em processo separado; heartbeat compartilhado nos dois workers; desligamento limitado com `AbortSignal`; expurgo independente e idempotente; status centralizados; `structuredCall` e `RepositorySandbox` em `src/common/ai`; aviso de fim de turnos/orçamento; prompts `v2`.

**Smoke:** `node dist/worker.js` contra o banco de dev (filas vazias, sem chamada paga) sobe sem nenhuma rota HTTP e registra `{"aiAnalysisQueue":true,"agentOpsQueue":true,"retentionPurge":true}`.

**Testes:** ver tabela abaixo.

| Comando                 | Fase 1               | Fase 2                                 |
| ----------------------- | -------------------- | -------------------------------------- |
| `pnpm typecheck`        | ✅                   | ✅                                     |
| `pnpm lint`             | ✅                   | ✅                                     |
| `pnpm test`             | ✅ 515               | ✅ 515 (shared 286 · api 146 · web 83) |
| `pnpm test:integration` | ✅ 143               | ✅ 145 (12 arquivos)                   |
| `pnpm build`            | ✅                   | ✅                                     |
| `pnpm format:check`     | ✅ (após formatação) | ✅                                     |

Os totais da Fase 2 já descontam os testes removidos com o builder. Novos: helper de heartbeat/espera limitada, sinal de abortar e aviso de fim de turnos no loop, sandbox em `common/ai`, flag do expurgo; integração: expurgo paralelo, índice ↔ lista de status, duas instâncias disputando a fila, desligamento no meio da execução.

**Próxima fase (3):** ferramentas read-only com dados agregados (métricas de IA, feedback, decisões anteriores dos achados — incluindo aprovadas e adiadas no contexto, para os agentes não repetirem), classificação de dados por ferramenta e deduplicação. Não depende de decisão do usuário.

### 28/11/2026 — Fase 3 (dados operacionais agregados) ✅

**Entregue:** `AgentDataService` (só agregados) + 4 ferramentas `aggregate`; classes de dados no Tool Registry; deduplicação determinística; contexto com aprovadas/adiadas/rejeitadas; prompts v3; catálogo no painel com a classe de cada ferramenta. `AiMetricsService` passou a ser exportado pelo módulo de IA (única dependência de domínio do Agentic Ops, só agregados).

**Testes:** tabela abaixo.

**Próxima fase (4):** "Investigar mais" a partir de um achado, comparação entre execuções e — se D2 for decidido — execuções agendadas com orçamento mensal. A parte sem agendamento não depende de decisão.

| Comando                 | Fase 3                                 |
| ----------------------- | -------------------------------------- |
| `pnpm typecheck`        | ✅                                     |
| `pnpm lint`             | ✅                                     |
| `pnpm format:check`     | ✅                                     |
| `pnpm test`             | ✅ 519 (shared 286 · api 150 · web 83) |
| `pnpm test:integration` | ✅ 147 (12 arquivos)                   |
| `pnpm build`            | ✅                                     |

### 28/11/2026 — Fase 4 (aprofundamento e comparação) ✅

**Entregue:** migration `agent_ops_followups` (`agent_requests.parent_finding_id` + índice; tabela `agent_finding_recurrences` append-only); `followUpPlan`; contexto com o achado de origem; registro de reaparições na deduplicação; `GET /requests/:id` com `parentFinding` e `comparison`; `recurrenceCount` nos achados; endpoint de aprofundamento; botão "Investigar mais" (com confirmação de custo) e card de comparação na web. Migration aplicada no banco de dev sem perda (9 achados preservados).

| Comando                 | Fase 4                                 |
| ----------------------- | -------------------------------------- |
| `pnpm typecheck`        | ✅                                     |
| `pnpm lint`             | ✅                                     |
| `pnpm format:check`     | ✅                                     |
| `pnpm test`             | ✅ 524 (shared 286 · api 152 · web 86) |
| `pnpm test:integration` | ✅ 149 (12 arquivos)                   |
| `pnpm build`            | ✅                                     |

**Próxima fase (5):** propostas de implementação **sem executar** — a partir de uma recomendação aprovada, um agente escreve a proposta de mudança (arquivos, passos, testes, riscos) como artefato; novo degrau "autorizar implementação" com permissão própria. Não depende de decisão sua para começar; a autorização em si continua humana.

### 28/11/2026 — Fase 5 (propostas de implementação, sem executar) ✅

**Entregue:** planejador de implementação, `submit_proposal` com validação, `purpose` das solicitações (ANALYSIS/FOLLOW_UP/PROPOSAL), propostas persistidas, degrau "autorizar implementação" com permissão e auditoria próprias, telas.

**Incidente de migração (resolvido):** o índice `agent_requests_parent_finding_id_idx` da Fase 4 foi criado só no SQL; o Prisma via diferença e o `migrate dev` pedia **reset do banco** de forma interativa (por isso travava). Nenhum reset foi feito: dois processos `migrate dev` presos foram encerrados (liberando o lock), o índice foi declarado no schema e a migration foi gerada por `migrate diff` e aplicada com `migrate deploy` (não interativo, nunca reseta). Banco de dev em sincronia e dados preservados.

| Comando                 | Fase 5                                 |
| ----------------------- | -------------------------------------- |
| `pnpm typecheck`        | ✅                                     |
| `pnpm lint`             | ✅                                     |
| `pnpm format:check`     | ✅                                     |
| `pnpm test`             | ✅ 533 (shared 289 · api 156 · web 88) |
| `pnpm test:integration` | ✅ 151 (12 arquivos)                   |
| `pnpm build`            | ✅                                     |

**Fase 6 continua bloqueada** até as decisões D3 (ambiente isolado), D4 (plataforma do agente implementador), D6 (credenciais GitHub de escopo mínimo) e D9 (segregação), além de autorização explícita sua para começar.

### 28/11/2026 — Fase 6 (implementação em sandbox, branch local) ✅

**Decisões do usuário:** D3 Docker, D4 Claude Agent SDK, D6 branch local, D9 outra pessoa.

**Entregue:** `implementation/{agent,executor,sandbox,workspace}.ts`; migration `agent_ops_implementation` (purpose `IMPLEMENTATION`, `agent_implementation_runs` com índice de uma ativa por proposta e CHECKs); permissão `agent_ops.execute_implementation`; D9 nos degraus "autorizar" e "iniciar"; `POST /proposals/:id/implement` e `GET /implementation/availability`; telas; imagem `infra/agent-sandbox/Dockerfile` + `sandbox:build`. Dependências novas: `@anthropic-ai/claude-agent-sdk` 0.3.332 e `zod` 4.

**Smoke do sandbox real** (sem modelo, sem custo), sobre o checkout montado somente leitura: preparação ok; **typecheck ✓ (25 s), lint ✓ (12 s), testes unitários ✓ (47 s), format ✓ (7 s) — 97 s no total**. Verificado à parte: `touch /src/x` → "Read-only file system"; acesso HTTPS → `EAI_AGAIN` (sem rede); usuário `node`; `.env` removido da cópia.

**Problemas encontrados no caminho (todos resolvidos e cobertos):**

1. `pnpm install --offline` do pnpm 11 ainda busca metadados no registro (idade mínima de publicação) e travava sem rede → dependências passaram a ser **instaladas na imagem**; no container só se copia o código; lockfile diferente → falha proposital.
2. `tar` excluía só o `node_modules` da raiz; junções do Windows dos pacotes sobrescreviam os do container → exclusão em qualquer nível (+ `dist`, `var`, código gerado).
3. Prisma tentava baixar o `schema-engine` sem rede → engines e `openssl` baixados no build.
4. Teste meu dependia de caminho do Windows (pego pelo sandbox Linux) → corrigido.
5. Faltava `git` na imagem para os testes do workspace → adicionado.
6. Montando o checkout principal, o `.env` entraria na cópia (na execução real a cópia vem do git, sem `.env`) → a cópia agora remove `.env*` (exceto `.env.example`) e chaves.

| Comando                 | Fase 6                                 |
| ----------------------- | -------------------------------------- |
| `pnpm typecheck`        | ✅                                     |
| `pnpm lint`             | ✅                                     |
| `pnpm format:check`     | ✅                                     |
| `pnpm test`             | ✅ 549 (shared 292 · api 166 · web 91) |
| `pnpm test:integration` | ✅ 153 (12 arquivos)                   |
| `pnpm build`            | ✅                                     |
| Sandbox real (Docker)   | ✅ 4/4 verificações, sem rede          |

**Não verificado:** uma implementação real pelo agente (Agent SDK + modelo) — é paga e precisa da sua autorização; também precisa de um **segundo admin** (D9). Tempo de uma execução real: agente + ~1,5 min por `run_checks` + ~1,5 min da verificação final.

**Todas as fases do plano estão concluídas.** Próximos passos possíveis, cada um exigindo decisão: abrir PR em rascunho no GitHub (credencial mínima, D6 revisitada), agendamento (D2), trava de dados em produção (D1), teto diário da IA de crédito (D8), remover tabelas do builder (D7).

### 30/11/2026 — Decisões pendentes resolvidas

O usuário seguiu as recomendações: **D1** implementada (trava de dados de IA em produção, com teste); **D2** sem agendamento; **D6** esperar implementações reais; **D7** manter histórico; **D8** sem teto diário no piloto. Restam apenas ações que exigem autorização caso a caso: rodadas pagas (implementação real e análise com prompts v3) e publicar a branch (push + PR para `main`).
