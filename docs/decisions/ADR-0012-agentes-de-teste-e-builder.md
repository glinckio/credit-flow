# ADR-0012 — Agentes por papel para testar fluxos e agente "builder" de melhorias

- **Status:** Aceito; **a parte do builder foi substituída pelo [ADR-0013](ADR-0013-agentic-operations.md) em 28/11/2026** (módulo, página `/admin/insights`, comando `/builder` e permissão `builder.manage` removidos; as tabelas `builder_*` ficaram só como histórico). Os agentes por papel continuam valendo.
- **Data:** 27/11/2026
- **Relacionado:** [ADR-0011](ADR-0011-ia-apoio-ao-analista.md) (IA do produto), [ADR-0010](ADR-0010-testes-e2e.md) (E2E)

## Contexto

O produto pediu duas ferramentas de engenharia com agentes de IA, fora do fluxo de crédito:

1. **Agentes por papel** (operador, analista, operador com permissão de decisão, admin) que usam o sistema como pessoas usariam, para testar os fluxos de ponta a ponta e relatar problemas de uso. Comando `/init-agents-tests`.
2. **Builder**: um agente que lê o projeto e registra insights de melhoria, visíveis numa página web. Comando `/builder` e botão "Gerar insights" na web.

O ADR-0011 descartou agentes **no produto** (decisão de crédito e análise de documentos seguem um workflow determinístico). Aqui o modelo precisa escolher os próprios passos (explorar o código, decidir que tela usar), então um agente com ferramentas é o formato certo — mas só como ferramenta de engenharia, nunca no caminho da decisão de crédito.

## Decisão

1. **Loop de agente próprio sobre a Messages API** (`runToolAgent`, `apps/api/src/common/ai/tool-agent.ts`), com o SDK que o projeto já usa, sem dependência nova. Ferramentas definidas por nós, sem shell nem escrita em arquivos. Limites rígidos de turnos e de custo estimado; recusa, erro do provedor e `max_tokens` encerram o agente sem exceção. Não foi usado Managed Agents: os agentes precisam alcançar a API local e o código local, o que um container hospedado não alcança.
2. **Modelo:** `claude-haiku-5-5` (o mesmo do produto, escolha do produto por custo) para papéis e builder.
3. **Agentes por papel** (`apps/api/agents/`):
   - Cada ferramenta é uma chamada à **API real** com a sessão da pessoa; as permissões testadas são as do backend. O agente nunca vê senha (a sessão é aberta em código).
   - O operador escolhe **qual** documento anexar, nunca o conteúdo: os PDFs (com camada de texto) são gerados em código a partir da persona sintética do cenário, pela mesma DSL do eval.
   - Rodam em **banco isolado** (`creditflow_agents`, recriado a cada rodada) e numa API própria (porta 3200) com `AI_PROVIDER=anthropic`. Os dados de desenvolvimento nunca são tocados.
   - Três cenários (aprovação com pendência; renda divergente com decisão pelo operador decisor; atribuição, cancelamento e liberação), cada fase com um objetivo em linguagem natural. Depois das fases, **verificações determinísticas** leem a API e dizem se o fluxo terminou onde devia; sondas de permissão (sem modelo) confirmam o que cada papel não pode fazer.
   - Na simulação o agente analista registra decisão de crédito: aceitável só porque é teste em banco descartável com dados sintéticos. No produto, a decisão continua exclusivamente humana.
4. **Builder** (`apps/api/src/modules/builder/`):
   - Ferramentas só de leitura (`list_dir`, `read_file`, `search_code`) presas à raiz do repositório (caminho real, sem `..`, sem absolutos, sem links para fora). Nunca enxerga `.env*` (exceto `.env.example`), chaves, `node_modules`, `.git`, `dist`, `var`, código gerado nem `.claude`. O conteúdo lido é tratado como dado, não instrução.
   - `submit_insight` valida categoria, prioridade, tamanhos e mantém só arquivos que existem; no máximo 15 insights por execução.
   - Execução na própria API (uma por vez, garantido por índice único parcial), com teto `BUILDER_MAX_COST_USD` (padrão US$ 0,30) e `BUILDER_MAX_TURNS`. Execução web interrompida por reinício vira `FAILED/interrupted`, sem retomada.
   - Disponível em **qualquer ambiente, só para admin** (`builder.manage`), por decisão do produto. Precisa de `ANTHROPIC_API_KEY` e do código-fonte no servidor (`BUILDER_SOURCE_DIR`, padrão: o próprio repositório); sem eles, a página explica e o botão fica desabilitado.
   - Insights podem ser aceitos, descartados ou reabertos; nada é implementado automaticamente. Auditoria: `builder.run_requested`, `.run_completed`, `.run_failed`, `.insight_reviewed` (sem conteúdo do código).
5. **Custo:** toda rodada paga (comandos ou botão) mostra antes o teto/estimativa; os comandos do Claude Code pedem autorização explícita a cada rodada. Os testes automatizados usam clientes falsos roteirizados e o ambiente de teste força `AI_PROVIDER=disabled` e chave vazia, mesmo que o `.env` do desenvolvedor ligue a IA.

## Consequências

- Os agentes por papel encontram problemas de uso que testes roteirizados não pegam, mas não são determinísticos: o veredito vem das verificações em código, não do relato do agente.
- O builder envia trechos do código-fonte à Anthropic. Aceitável para este repositório (sem segredos versionados); em outro contexto exigiria revisão.
- Em produção, o botão só funciona se o código-fonte estiver no servidor e houver chave; cada clique tem custo (limitado pelo teto).

## Primeiras rodadas reais (27/11/2026, `claude-haiku-5-5`, autorizadas)

- **Agentes, 1ª rodada (US$ 0,047):** 13/16 verificações. As 3 falhas eram do roteiro (a decisão é auditada na entidade `CreditDecision`; o cenário de divergência não dizia a política de crédito, e o analista pediu complementação). Corrigido, a **2ª rodada passou 16/16 (US$ 0,028)**.
- **Builder, 1ª rodada (US$ 0,31):** sem cache de prompt, o histórico era reenviado a cada turno (2,47M tokens de entrada), passou do teto em uma chamada e registrou 3 insights de "teste". Correções: cache de prompt (prefixo estático + histórico), custo calculado com preço de cache, parada antes de uma chamada que ultrapassaria o teto, validação mínima dos insights e registro à medida que encontra. Achou um bug real (ordenação depois do corte em 200), corrigido. **2ª rodada: US$ 0,021, 6 insights concretos, nenhum de teste.**
- Achados de produto relatados pelos agentes (para decisão, não implementados): a auditoria filtrada pela solicitação não mostra eventos de parecer, decisão, documentos e pendências (gravados em outras entidades); um parecer "solicitar informações" é aceito sem pendência aberta, e quem decide só vê aprovar/reprovar.
