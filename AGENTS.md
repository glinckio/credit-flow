# AGENTS.md — regras para agentes de IA neste repositório

Vale para qualquer agente que leia ou altere este código (Claude Code, agentes do próprio CreditFlow, outros assistentes). Fonte da evolução agêntica: [docs/agentic/IMPLEMENTATION-PLAN.md](docs/agentic/IMPLEMENTATION-PLAN.md).

## Invariantes (não negociáveis)

1. **Crédito é decisão humana.** Nenhum código, prompt ou agente aprova, reprova ou pontua crédito. `application.decide` é de analista ou operador com `canDecide`; admin nunca decide. O pipeline de IA do produto é determinístico ([ADR-0011](docs/decisions/ADR-0011-ia-apoio-ao-analista.md)) — não transforme em multiagente.
2. **Sem dados reais.** Somente dados sintéticos. Nunca envie a um modelo documentos, CPF/CNPJ, e-mails, segredos ou conteúdo de `var/`/`.env*`.
3. **Degraus de autorização independentes:** recomendação aprovada ≠ implementação autorizada ≠ PR aberto ≠ merge ≠ deploy. Nenhum agente avança um degrau sem a autorização explícita daquele degrau.
4. **Execuções pagas** (evals reais, `/init-agents-tests`, solicitações de Agentic Operations) só com autorização explícita do usuário a cada rodada, mostrando antes o teto de custo.
5. **Sem dependência nova** sem justificativa registrada em ADR ou no plano.

## Como trabalhar aqui

- Monorepo pnpm: `apps/api` (NestJS + Prisma), `apps/web` (React), `packages/shared` (contratos puros), `e2e/` (Playwright). Visão geral em [docs/architecture.md](docs/architecture.md); decisões em `docs/decisions/`.
- Antes de mudar: `git status`, ler o ADR da área, rodar os testes da área.
- Verificação mínima de uma mudança: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:integration` (Postgres do `docker compose` no ar).
- Regras de negócio compartilhadas ficam em `packages/shared`; a API impõe, a web só orienta.
- Toda rota declara acesso (`@Public`, `@Authenticated` ou `@RequirePermissions`); o `AccessGuard` é default-deny.
- Integridade crítica também no banco (CHECKs, índices parciais, triggers append-only) — acompanhe com teste de integração.
- Testes nunca chamam modelo real: clientes roteirizados/gravados; o ambiente de teste força `AI_PROVIDER=disabled`.

## Agentes do produto

| Agente               | Onde                               | Pode                                                                         | Não pode                                       |
| -------------------- | ---------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------- |
| Extrator / narrativa | `apps/api/src/modules/ai-analysis` | 1 chamada estruturada, sem ferramentas                                       | decidir, escrever dados oficiais               |
| Agentes por papel    | `apps/api/agents`                  | usar a API com a sessão do papel, em banco isolado                           | tocar o banco de desenvolvimento               |
| Agentic Operations   | `apps/api/src/modules/agent-ops`   | orquestrador + especialistas: ler o repositório, registrar achados           | alterar código, dados ou decisões              |
| Implementador        | `agent-ops/implementation`         | editar uma cópia isolada; verificar no sandbox Docker sem rede; branch local | shell, rede, push, merge, deploy, dependências |
