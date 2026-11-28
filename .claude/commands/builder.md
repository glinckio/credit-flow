---
description: Roda o agente builder, que lê o projeto (somente leitura) e registra insights de melhoria na página web "Insights do Builder"
---

Rode o builder do CreditFlow (ADR-0012). Ele grava os insights no banco de desenvolvimento, e eles aparecem na web em Administração → Insights do Builder (`/admin/insights`), onde também dá para gerar manualmente pelo botão "Gerar insights".

1. Mostre o teto de custo sem gastar nada:
   `pnpm --filter @creditflow/api -s exec tsx agents/run-builder.ts`
2. Mostre ao usuário o teto (`BUILDER_MAX_COST_USD`, padrão US$ 0,30) e os insights ainda não avaliados da última execução, se houver. **Peça autorização explícita** antes da rodada paga. Sem autorização, pare aqui.
3. Com autorização, garanta que o banco de desenvolvimento está no ar e com as migrations aplicadas (`pnpm --filter @creditflow/api db:migrate:deploy`) e rode em segundo plano:
   `env -u ANTHROPIC_AUTH_TOKEN pnpm --filter @creditflow/api -s builder:run --confirm`
   Se responder que já existe uma execução em andamento, não insista: informe o usuário.
4. Resuma para o usuário: status, custo, quantidade de insights e os de prioridade alta (título + sugestão em uma linha). Lembre que a avaliação (aceitar/descartar) é feita na página web.
5. Não implemente nenhum insight automaticamente: pergunte quais o usuário quer levar adiante.

Nunca imprima a chave `ANTHROPIC_API_KEY` nem a coloque em comandos.
