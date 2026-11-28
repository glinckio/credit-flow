---
description: Simula o fluxo de trabalho de cada papel (operador, analista, operador decisor, admin) com agentes de IA contra a API real, em banco isolado
argument-hint: '[cenário] [--max-usd N]'
---

Rode os testes com agentes por papel do CreditFlow (ADR-0012). Argumentos: $ARGUMENTS

1. Rode a simulação sem custo para mostrar o plano e a estimativa:
   `pnpm --filter @creditflow/api -s exec tsx agents/run-agents.ts` (acrescente `--scenario <id>` se o usuário passou um cenário; cenários: `aprovacao-com-pendencia`, `divergencia-renda`, `atribuicao-e-cancelamento`).
2. Mostre ao usuário a estimativa de custo e os cenários, junto com o resultado da última rodada em `var/agents/reports/` (se houver), e **peça autorização explícita** antes da rodada paga. Sem autorização, pare aqui.
3. Com autorização, rode em segundo plano (pode levar alguns minutos):
   `env -u ANTHROPIC_AUTH_TOKEN pnpm --filter @creditflow/api -s agents:test --confirm` (com os mesmos `--scenario` / `--max-usd` do usuário). O script recompila shared e API, recria o banco `creditflow_agents`, sobe a API na porta 3200 com `AI_PROVIDER=anthropic` e derruba tudo no fim. Nunca use o banco de desenvolvimento.
4. Leia o relatório mais recente em `var/agents/reports/*.md` e resuma para o usuário:
   - verificações que falharam (por cenário e de permissões) e a causa provável;
   - problemas de uso ou bugs relatados pelos agentes ("Relato do agente");
   - custo real (agentes + análises de IA do produto).
5. Não corrija nada automaticamente: proponha as correções e pergunte.

Nunca imprima a chave `ANTHROPIC_API_KEY` nem a coloque em comandos.
