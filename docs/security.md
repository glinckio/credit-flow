# Segurança — CreditFlow (Parte A)

Estado atual: Parte A concluída (backend, frontend e testes ponta a ponta).

## Autenticação

| Aspecto          | Implementação                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Credencial       | e-mail + senha. Senha: mín. 12, máx. 128 caracteres                                                                                                                                        |
| Hash             | Argon2id (`@node-rs/argon2`), m=19 MiB, t=2, p=1 (baseline OWASP). Parâmetros ficam no próprio hash                                                                                        |
| Sessão           | token aleatório de 256 bits em cookie `cf_session` (`HttpOnly`, `SameSite=Lax`, `Path=/api`, `Secure` em produção). No banco só o SHA-256 do token                                         |
| Expiração        | deslizante, `SESSION_TTL_HOURS` (padrão 8h); renovação gravada no máximo 1×/min                                                                                                            |
| Revogação        | logout; desativação do usuário; reset de senha pelo admin; troca de senha (encerra as demais sessões)                                                                                      |
| Falhas de login  | resposta idêntica para e-mail inexistente, senha errada ou usuário inativo; hash "dummy" verificado quando o e-mail não existe (tempo de resposta semelhante); motivo real só na auditoria |
| Força bruta      | `LOGIN_RATE_LIMIT` tentativas/min por IP + e-mail (padrão 5) → 429                                                                                                                         |
| Senha temporária | usuários criados ou resetados pelo admin ficam com `mustChangePassword`; até trocarem só acessam `/auth/me`, `/auth/logout`, `/auth/change-password`                                       |

Recuperação de senha por e-mail não existe no MVP (decisão 6.5 do plano): o admin redefine uma senha temporária.

## Autorização (RBAC)

- Matriz papel → permissões em [`packages/shared/src/permissions.ts`](../packages/shared/src/permissions.ts), testada combinação a combinação.
- `application.decide`: ANALYST sempre; OPERATOR só com `canDecide`; ADMIN nunca (segregação de funções). `canDecide` só pode ser concedido a OPERATOR.
- `AccessGuard` global, **default deny**: toda rota precisa declarar `@Public()`, `@Authenticated()` ou `@RequirePermissions(...)`. Rota sem declaração responde 403, e um teste de integração varre todos os controllers e falha se alguma rota não declarar.
- Permissões são recalculadas a cada requisição a partir do usuário no banco: mudança de papel/concessão vale na hora.
- IDs malformados e inexistentes respondem 404 igual (não revelam existência).
- Além da permissão da rota, o service reaplica a máquina de estados (status + permissão) e regras de objeto: analista não vê rascunhos (404); ações de análise só pelo responsável (`403 not-assignee`); cancelar em análise e reabrir só admin.

## CSRF

Cookie `SameSite=Lax` **+** cabeçalho obrigatório `X-Requested-With` em métodos que alteram estado **+** rejeição de `Origin` diferente de `WEB_ORIGIN`. CORS desabilitado (front e API na mesma origem via proxy do Vite).

## HTTP

- `helmet` (inclui `X-Content-Type-Options: nosniff`, CSP padrão, `X-Frame-Options`), `x-powered-by` desligado.
- Validação global de DTOs: propriedades desconhecidas são **rejeitadas** (não ignoradas).
- Erros em RFC 9457 (`application/problem+json`) com `requestId`; erros inesperados nunca expõem stack, SQL ou mensagens internas.
- `X-Request-Id` aceito se bem-formado (8–64 `[A-Za-z0-9-]`), senão gerado; devolvido na resposta e gravado na auditoria.

## Documentos

Detalhes em [ADR-0007](decisions/ADR-0007-documentos.md):

- Allowlist PDF/PNG/JPEG por **assinatura do conteúdo**; extensão precisa corresponder; MIME do navegador ignorado; 10 MB.
- Armazenados fora de pasta pública, com chave UUID opaca, sem extensão, permissão 0600; nenhum dado do usuário compõe o caminho.
- Nunca executados nem servidos inline: download autorizado com `attachment`, `nosniff`, `no-store` e CSP `sandbox`; cada download é auditado.
- Sem antivírus no MVP (limite conhecido).

## Logs

JSON estruturado (pino). Nunca registram corpo nem query string. Redação de `cookie`, `authorization`, `set-cookie`, senhas, hashes, tokens, `documentNumber`, `email`, `phone`. Health check não é logado. Verificado manualmente com o servidor real: nenhum e-mail, cookie, senha ou hash nos logs.

## Auditoria

- Gravada **na mesma transação** da alteração (`AuditService.record(tx, …)`).
- Ator, data/hora, ação, entidade, `before`/`after` com campos permitidos, `requestId`, IP, user-agent.
- Rede de segurança: chaves que pareçam segredo (`password`, `token`, `hash`, `secret`, `cookie`, `authorization`) são descartadas em qualquer profundidade.
- Tabela append-only (trigger no banco).
- Consulta apenas por administradores (`audit.read`), paginada e filtrável; ids `BIGINT` expostos como string.

Eventos atuais: `auth.login_succeeded`, `auth.login_failed` (com motivo), `auth.logout`, `auth.password_changed`, `user.created`, `user.updated`, `user.deactivated`, `user.activated`, `user.password_reset`, `customer.created` (só tipo e status — os dados pessoais ficam no próprio registro), `customer.updated` (somente os campos alterados, com valor anterior e novo), `application.created`, `application.updated` (campos alterados), `application.status_changed` (com motivo e transição), `application.assigned`, `issue.created`, `issue.resolved`, `document.uploaded` (metadados e SHA-256, sem nome original), `document.downloaded`, `document.validated`, `document.removed`, `review.created`, `decision.recorded` (resultado, justificativa e parecer referenciado).

## Verificação

Além das suítes de integração, o teste ponta a ponta confirma no navegador real que um operador autenticado recebe 403 ao chamar diretamente rotas de administração e de decisão, e que uma requisição mutável sem o cabeçalho CSRF é recusada mesmo com sessão válida.

## Limites conhecidos

- Sem bloqueio de conta após N falhas (só rate limit), sem MFA.
- Rate limit em memória: vale por instância da API (suficiente para o MVP de instância única).
- CSP padrão do helmet também se aplica ao Swagger UI (verificado: renderiza).

## IA de apoio (Parte B)

Decisões em [ADR-0011](decisions/ADR-0011-ia-apoio-ao-analista.md); estado atual em [plano-parte-b.md](plano-parte-b.md).

- A IA não altera solicitação, documentos, pareceres nem decisões; nenhuma rota de IA escreve fora das tabelas `ai_*`.
- Leitura: `ai_analysis.read` (analista, admin, operador com `canDecide`) + mesma visibilidade da solicitação (rascunho oculto → 404). Reprocessar e avaliar achados: `ai_analysis.request` + analista responsável. Métricas agregadas (`GET /ai-metrics`): `ai_analysis.metrics`, só admin; só contagens e valores, nunca conteúdo extraído, trechos ou comentários.
- Avaliação de achado (correto/incorreto + comentário): o comentário pode citar o documento, então fica fora da auditoria (que guarda só veredito, assunto e tipo do achado) e é apagado no expurgo.
- `AI_PROVIDER=recorded` (respostas gravadas, usado no E2E) é recusado com `NODE_ENV=production`.
- Conteúdo de documento é dado não confiável: chamada sem ferramentas, saída validada por código, valores só viram fato com evidência verificada; documento com texto dirigido a uma IA não gera fato.
- Logs e auditoria nunca contêm valores extraídos nem trechos de documento; o expurgo remove o conteúdo após `AI_RETENTION_DAYS`.
- Somente dados sintéticos no piloto. **Trava técnica (D1):** com `NODE_ENV=production`, `AI_PROVIDER=anthropic` só inicia com `AI_PRODUCTION_DATA_APPROVED=true`, declarado depois de aprovados o contrato com o provedor e a política de dados.
- **Agentes de engenharia (ADR-0012; o builder foi removido e substituído pelo Agentic Operations, ADR-0013):** os agentes por papel só agem pela API, com a sessão (e as permissões) de cada papel, em banco isolado e descartável; nunca veem senha. O builder só lê o repositório (sem `.env*`, chaves, `node_modules`, `.git`, `dist`, `var`), não escreve nem executa nada, roda um por vez, com teto de custo, e só admin (`builder.manage`) o dispara ou vê os insights. Testes automatizados forçam `AI_PROVIDER=disabled` e chave vazia.
- PDFs são lidos pelo PDF.js apenas para extrair texto (sem renderização, sem fontes, sem XFA); falha de leitura = documento sem camada de texto.
- `ANTHROPIC_API_KEY` só no `.env` (gitignored); a validação de ambiente nunca ecoa o valor; erros do provedor são registrados só com classe e status.
- Narrativa (B4): o modelo recebe só ids, assuntos, tipos de achado e nomes genéricos ("Documento 2"); nunca o documento, valores ou nomes de arquivo (texto controlado por quem envia). Valores entram por marcadores substituídos no backend; a validação em código descarta a narrativa inteira se houver frase sem referência, número fora de marcador, termo de decisão/acusação, afirmação contrária ao achado ou ponto de atenção omitido. Narrativa rejeitada não guarda o texto, só os motivos.
- **Agentic Operations (ADR-0013):** só admin (`agent_ops.read|request|review`). A requisição HTTP só enfileira; o worker executa com teto de custo por solicitação e diário, prazo, turnos e cancelamento. Os especialistas leem o repositório pelo sandbox do builder (sem `.env*`, chaves, `var/`, `.git`, dependências) com busca literal (nenhuma regex do modelo roda na API) e só gravam achados. O texto da solicitação é recusado se tiver CPF/CNPJ válido, e-mail ou sequência longa de dígitos. Plano e consolidação do modelo são validados por código (só agentes do registro; só achados existentes). Aprovar uma recomendação não autoriza implementação. Trace de ferramentas append-only (sem conteúdo de arquivo); auditoria sem o texto da solicitação. Desligado em produção por padrão (`AGENT_OPS_ENABLED`).
- **Agentic Operations — degraus (ADR-0013, Fases 4–5):** aprovar recomendação (`agent_ops.review`) → gerar proposta de implementação, só para aprovadas (`agent_ops.request`) → autorizar implementação (`agent_ops.authorize_implementation`). Cada degrau é auditado; nenhum executa código, cria branch, faz merge ou deploy. Ferramentas dos agentes declaram classe de dado (`code` ou `aggregate`; não existe classe pessoal), com teste de integração que semeia dados sensíveis e verifica que nada vaza.
- **Implementação por agente (ADR-0013, Fase 6):** só proposta autorizada, iniciada por quem não aprovou a recomendação (`agent_ops.execute_implementation`). O agente (Agent SDK) edita apenas uma cópia `git worktree` (sem Bash, web, `.git`, CI, infra, dependências ou segredos; ambiente sem `DATABASE_URL`/segredos). Código só executa no container Docker `--network none`, sem capabilities, usuário sem privilégio, limites de CPU/memória, fonte somente leitura. Hooks do git desligados. Resultado: branch local; nunca push, merge ou deploy (auditado).
