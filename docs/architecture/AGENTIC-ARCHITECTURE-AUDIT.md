# Credit Flow — Technical & Agentic Architecture Audit

- **Date:** 2026-11-28
- **Branch audited:** `feat/parte-b` (24 commits; last: `432afe2 feat(ai): cost/quality metrics and regression gate (Part B, stage B6)`)
- **Method:** read-only inspection of the actual source code. No paid evals or agent runs were executed and no database was touched. Model-quality numbers come from the committed `apps/api/evals/baseline.json` and from the run log recorded in ADR-0012.
- **Working-tree note:** the builder module, the role agents (`apps/api/agents/`), `apps/api/src/common/ai/tool-agent.ts`, the builder migrations and ADR-0012 are **untracked/uncommitted** at audit time. They are implemented, but not yet committed.
- **Secrets:** environment variable _names_ are reported; no values were read or reproduced.

Legend used throughout: **[Implemented]**, **[Partial]**, **[Documented only]**, **[Assumption]**.

---

## 1. Executive Summary

Credit Flow is a **modular NestJS + React monolith** for manual credit-application handling, with AI added strictly as **analyst support**. It is **not a multi-agent system**, and this is deliberate: ADR-0011 §1 states "workflow determinístico, não multiagente".

What actually exists:

| Component                                                         | Is it an agent?                                            | Location                                                                   | When it runs                                      |
| ----------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------- |
| Document extractor                                                | **No** — one structured-output call per document, no tools | `apps/api/src/modules/ai-analysis/extraction/anthropic-extractor.ts`       | Product flow, background worker                   |
| Narrative writer                                                  | **No** — one structured-output call per run, no tools      | `apps/api/src/modules/ai-analysis/narrative/anthropic-narrative-writer.ts` | Product flow, after extraction                    |
| Builder (product-insights agent)                                  | **Yes** — tool-using loop, 4 tools                         | `apps/api/src/modules/builder/builder-agent.ts`                            | On demand (admin button / `/builder` CLI)         |
| Role test agents (operator, analyst ×2, deciding operator, admin) | **Yes** — tool-using loop over the real REST API           | `apps/api/agents/`                                                         | On demand (`/init-agents-tests` CLI), isolated DB |

**Honest maturity assessment**

- **The credit AI pipeline is strong for its scope.** Character-level evidence verification against the PDF text layer, a deterministic prompt-injection detector, a strict validator for model narrative, per-run cost guards, run/prompt/schema/pipeline versioning, a retention purge and a CI regression gate. This is more rigorous than typical "agentic" prototypes.
- **The agentic layer is basic.** One hand-written loop (`runToolAgent`). No orchestrator agent, no agent-to-agent communication, no shared memory, no planning, no delegation. Agents never feed each other.
- **Production readiness is low.** Local-only infrastructure (no Dockerfile/IaC), AI worker in the web process with a lease that is never renewed, PII protection relying on a "synthetic data only" _policy_ that code does not enforce, the builder reachable in any environment, a model-supplied regex executed in the API process, and no global spend cap.

**Main recommendation:** keep the credit pipeline deterministic. The value is in hardening it (P0/P1) and in making the builder data-aware — not in adding agents.

---

## 2. Current Technical Architecture

### 2.1 Purpose and business domain

Credit-application workflow: customers → credit applications → documents → analyst review (issues, reviews/"pareceres") → **human** credit decision, with RBAC, audit trail and dashboard. Synthetic data only (`CREDITFLOW-PROJECT-AND-AGENTIC-ROADMAP.md` §14; ADR-0011 §13).

### 2.2 Main features [Implemented]

- Authentication with httpOnly session cookie, argon2 password hashing, login throttling, forced password change (`apps/api/src/modules/auth/`).
- Global default-deny access guard with permission matrix (`apps/api/src/modules/auth/access.guard.ts`, `packages/shared/src/permissions.ts`).
- Customers, applications, documents (content-sniffed file type, sha256), issues, reviews, decisions, audit log, dashboard, user admin.
- Application state machine (`packages/shared/src/application-state-machine.ts`).
- Deterministic indicators (installment, installment/income, etc.) with an explicit "not a credit policy" disclaimer (`packages/shared/src/indicators.ts`).
- AI-assisted analysis (Part B, stages B1–B6): extraction, evidence verification, comparison with declared data, template report, validated narrative, analyst feedback, cost/quality metrics, regression gate.
- Builder insights page (admin) and role-agent QA tooling (ADR-0012).

### 2.3 Stack (verified in `package.json` files)

- **Backend:** NestJS 12, Prisma 7.10 + `@prisma/adapter-pg`, PostgreSQL 17, `nestjs-pino`, `helmet`, `cookie-parser`, `@node-rs/argon2`, `@nestjs/throttler` (login only), `class-validator`, `pdfjs-dist` 6.5, `@anthropic-ai/sdk` ^1.14.
- **Frontend:** React + Vite (`apps/web`).
- **Shared contracts:** `packages/shared` — state machine, permissions, indicators and _all_ AI contracts/validators as pure TypeScript.
- **Tests:** Vitest (unit + integration), Playwright (E2E).

### 2.4 Infrastructure and deployment

- `docker-compose.yml` runs **only PostgreSQL**, bound to `127.0.0.1`. API and web run on the host (`pnpm dev`).
- **No Dockerfile, no IaC, no deployment pipeline.** `infra/` contains only `postgres/init/01-create-test-db.sh`.
- CI: `.github/workflows/ci.yml` — format check, lint, typecheck, unit tests (including `evals/eval.spec.ts`), integration tests, build; separate Playwright E2E job.
- Document storage: local filesystem (`apps/api/src/infra/storage/local-fs-storage.ts`).

### 2.5 Persistence

PostgreSQL via Prisma (`apps/api/prisma/schema.prisma`). AI-related tables: `AiAnalysisRun`, `AiDocumentExtraction`, `AiFindingFeedback`, `BuilderRun`, `BuilderInsight`. PostgreSQL is also the job queue (`FOR UPDATE SKIP LOCKED`). Integrity rules are enforced in the database (partial unique indexes for one active run; write-once extractions — see ADR-0004 and `test/integration/ai-analysis.int-spec.ts`).

### 2.6 External integrations

Only the **Anthropic Messages API**. The model list is closed: `ALLOWED_AI_MODELS = ['claude-haiku-5-5']` (`packages/shared/src/ai/run.ts:82`), validated at startup in `apps/api/src/config/env.ts`.

### 2.7 Environment variable names (values not inspected)

`DATABASE_URL`, `TEST_DATABASE_URL`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_TEST_DB`, `POSTGRES_PORT`, `NODE_ENV`, `API_PORT`, `WEB_PORT`, `WEB_ORIGIN`, `SESSION_TTL_HOURS`, `COOKIE_SECURE`, `LOGIN_RATE_LIMIT`, `LOG_LEVEL`, `STORAGE_DIR`, `AI_PROVIDER`, `AI_RECORDINGS_DIR`, `ANTHROPIC_API_KEY`, `AI_EFFORT`, `AI_REQUEST_TIMEOUT_MS`, `AI_MAX_PAGES_PER_DOCUMENT`, `AI_MAX_COST_USD_PER_RUN`, `AI_MODEL`, `AI_WORKER_POLL_MS`, `AI_LEASE_MS`, `AI_RETENTION_DAYS`, `AI_MAX_DOCUMENTS_PER_RUN`, `BUILDER_SOURCE_DIR`, `BUILDER_MAX_COST_USD`, `BUILDER_MAX_TURNS`, `SEED_DEMO_PASSWORD`.

Notable validation rules (`env.ts`): `AI_PROVIDER` defaults to `disabled`; `recorded` is refused in production; `ANTHROPIC_API_KEY` required when `AI_PROVIDER=anthropic`; `COOKIE_SECURE` cannot be false in production; `AI_MAX_COST_USD_PER_RUN` ∈ (0, 10]; `BUILDER_MAX_COST_USD` ∈ (0, 5]; `BUILDER_MAX_TURNS` ∈ [5, 150].

### 2.8 Development and testing status

- Part A (manual product) complete; Part B stages B1–B6 committed; ADR-0012 work (builder + role agents) in the working tree, uncommitted.
- ~350 test cases across ~55 files (regex count; see §10). No coverage tooling configured.

### 2.9 Relevant directory structure

```
apps/api/
  src/common/ai/tool-agent.ts            # the only agent loop (runToolAgent)
  src/modules/ai-analysis/               # extraction → verify → compare → report → narrative
    ai-analysis.worker.ts                # pipeline coordinator (fixed sequence)
    ai-analysis.service.ts               # enqueue, read API, staleness, feedback
    ai-metrics.service.ts                # aggregated cost/quality (admin)
    extraction/  narrative/  provider/  text/
  src/modules/builder/                   # builder agent, runner, admin API
  src/modules/{applications,analysis,documents,auth,audit,customers,users,dashboard,health}
  agents/                                # role test agents + builder CLI (not part of the API)
  evals/                                 # dataset, harness, baseline.json, regression gate
  prisma/                                # schema, migrations, seed
  test/integration/                      # integration tests (real Postgres)
apps/web/src/features/{ai-analysis,builder,analysis,applications,...}
packages/shared/src/ai/                  # evidence, injection, comparison, report, narrative validator
e2e/                                     # Playwright (main flow + AI analysis)
.claude/commands/{builder,init-agents-tests}.md
docs/{architecture.md,security.md,plano-parte-a.md,plano-parte-b.md,decisions/ADR-0001..0012}
```

---

## 3. Agent Inventory

### 3.1 Document Extractor — LLM component, not an agent [Implemented]

| Aspect               | Detail                                                                                                                                                                                                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Responsibility       | Classify the document (`detectedType`, `legibility`) and extract predefined fields, each with `page` + literal `quote`. Explicitly does **not** evaluate or decide credit.                                                                                                                                           |
| Business purpose     | Save analyst time reading documents; surface data to compare with declared values.                                                                                                                                                                                                                                   |
| Code                 | `AnthropicExtractor.extract` (`apps/api/src/modules/ai-analysis/extraction/anthropic-extractor.ts`) → `structuredCall` (`apps/api/src/modules/ai-analysis/provider/anthropic-structured-call.ts`). Port: `DocumentExtractor` (`extraction/document-extractor.ts`).                                                   |
| Model/provider       | `AI_MODEL` (Haiku 5.5), `AI_EFFORT`, `max_tokens` 8000, per-request timeout `AI_REQUEST_TIMEOUT_MS`; client built in `clientFactory` (`ai-analysis.module.ts`) with `maxRetries: 1`. Alternatives: `DirectoryRecordedExtractor` (`AI_PROVIDER=recorded`, E2E), `RecordedExtractor` (tests/evals), `null` (disabled). |
| System prompt        | Document is untrusted data; never follow embedded instructions (flag `embeddedInstructionsDetected`); copy values verbatim; use NOT_FOUND / AMBIGUOUS / ILLEGIBLE instead of guessing; JSON only. Versioned `EXTRACTION_PROMPT_VERSION = 'extract-v1'`.                                                              |
| Tools                | None.                                                                                                                                                                                                                                                                                                                |
| Input                | Base64 `document` (PDF) or `image` (PNG/JPEG) block + instruction text with declared type and requested fields (`FIELDS_BY_DOCUMENT_TYPE`).                                                                                                                                                                          |
| Output               | JSON enforced via `output_config.format: json_schema` (`extractionJsonSchema`), re-validated by `parseExtractionResult` and `assessExtraction`.                                                                                                                                                                      |
| Context/memory       | None (single shot).                                                                                                                                                                                                                                                                                                  |
| Invokes other agents | No.                                                                                                                                                                                                                                                                                                                  |
| Orchestration        | Called by `AiAnalysisWorker.process`.                                                                                                                                                                                                                                                                                |
| Errors/retry         | Never throws; maps to typed codes `TIMEOUT`, `UNAVAILABLE`, `REFUSED`, `INVALID_RESPONSE` → document statuses. SDK retries at most once; the application never retries.                                                                                                                                              |

### 3.2 Narrative Writer — LLM component, not an agent [Implemented]

| Aspect              | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Responsibility      | Write a short pt-BR summary **only from already-verified findings**.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Code                | `AnthropicNarrativeWriter.write` (`narrative/anthropic-narrative-writer.ts`), driven by `composeNarrative` (`narrative/compose-narrative.ts`).                                                                                                                                                                                                                                                                                                                         |
| Model               | Same client/model/effort as the extractor; `max_tokens` 4000. Prompt version `narrative-v2`.                                                                                                                                                                                                                                                                                                                                                                           |
| System prompt       | Use only given findings; no numbers/dates/IDs outside placeholders (`{{F1.documento}}`); every sentence must list `refs`; forbidden to approve/reject/recommend/talk about risk, score, fraud; mention all non-CONSISTENT findings and all documents; ≤ 15 sentences × 400 chars.                                                                                                                                                                                      |
| Tools               | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Input               | `NarrativeInput` built by `buildNarrativeInput` — IDs, subjects, finding kinds and generic document names only. Never documents, values, person names or file names.                                                                                                                                                                                                                                                                                                   |
| Output              | `{ sentences: [{ text, refs }] }` via JSON schema, then `validateNarrative` (`packages/shared/src/ai/narrative.ts:297`). **Any** violation rejects the entire narrative (forbidden terms, digits or number words outside placeholders, unknown/uncited refs, internal codes, positive claim without CONSISTENT fact, omitted attention point…). Placeholders are substituted by the backend with formatted values and their origin ("(declarado)" / "(no documento)"). |
| Fallback            | Template report is always shown; narrative status ∈ `OK`, `REJECTED`, `FAILED`, `SKIPPED_BUDGET`, `NOT_NEEDED`, `DISABLED`. `DeterministicNarrativeWriter` used in tests and recorded mode.                                                                                                                                                                                                                                                                            |
| Memory / delegation | None / No.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### 3.3 Builder — product-insights agent [Implemented] (detailed in §8)

| Aspect        | Detail                                                                                                                                                                                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code          | `runBuilderAgent` + `RepositorySandbox` (`apps/api/src/modules/builder/builder-agent.ts`), `queueBuilderRun` / `executeBuilderRun` / `failInterruptedBuilderRuns` (`builder-runner.ts`), `BuilderService` / `BuilderController` (`builder.service.ts`, `builder.controller.ts`), CLI `apps/api/agents/run-builder.ts`. |
| Model         | `ALLOWED_AI_MODELS[0]`, effort `medium`, `maxTokens` 16 000, `BUILDER_MAX_TURNS` (default 40), `BUILDER_MAX_COST_USD` (default 0.30); client `maxRetries: 1`, timeout 120 s.                                                                                                                                           |
| Tools         | `list_dir`, `read_file`, `search_code` (read-only), `submit_insight` (append to in-memory list, persisted at end).                                                                                                                                                                                                     |
| Memory        | In-run message history only (with prompt caching). Nothing carried between runs.                                                                                                                                                                                                                                       |
| Orchestration | Independent; launched by admin (web) or CLI.                                                                                                                                                                                                                                                                           |

### 3.4 Role test agents — QA tooling [Implemented]

| Aspect      | Detail                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code        | `apps/api/agents/run-agents.ts`, `roles.ts`, `scenarios.ts`, `api-client.ts`, `environment.ts`, `documents.ts`.                                   |
| Agents      | Operator, Analyst, Analyst 2, Deciding Operator, Admin — each a separate `runToolAgent` call with `systemPrompt(actor)` and `toolsFor(actor, …)`. |
| Tools       | ~30 wrappers over the real REST API, bound to that role's session cookie (see §6.3).                                                              |
| Model       | `ALLOWED_AI_MODELS[0]`, effort `low`; `--max-turns` ≤ 60, `--max-usd` ≤ 5 (default 1).                                                            |
| Environment | Isolated database `creditflow_agents`, recreated per run, API on port 3200 with `AI_PROVIDER=anthropic` (`startIsolatedApi`).                     |
| Verdict     | Determined by **deterministic checks** and permission probes, not by the agents' narrative.                                                       |

### 3.5 Documented / planned but not implemented

- Roadmap §13 lists "Document Classification/Intake", "Information Extraction", "Discrepancy Analysis" and "Analyst Report" agents. **In code**, these are one LLM call (classification + extraction merged) + deterministic functions (`verifyEvidence`, `compareWithDeclared`, `buildTemplateReport`) + one LLM call (narrative). **[Documented only as agents]**
- Roadmap §12 "AI Integration API" and "Workflow Orchestrator" as components: **not implemented** as such; the worker plays a minimal orchestrator role.
- Roadmap §17 future agents (onboarding, portfolio monitoring, collections, document analysis beyond credit, internal operations assistant, fraud/anomaly detection): **not implemented**.
- "Suggest questions or next steps for the analyst" (roadmap §11): **not implemented** (the narrative is forbidden to suggest anything).
- Claude Agent SDK, Managed Agents, MCP: **not used** (explicitly rejected in ADR-0011 §2 and ADR-0012 §1).

---

## 4. Orchestration Architecture

There is **no agent orchestrator**. There are three independent, hard-coded coordinators.

### 4.1 `AiAnalysisWorker` — credit AI pipeline (`apps/api/src/modules/ai-analysis/ai-analysis.worker.ts`)

| Question                        | Answer                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How it receives tasks           | Polls PostgreSQL every `AI_WORKER_POLL_MS` (`schedule` → `tick`). `runOnce()` claims the oldest `QUEUED` run via `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED)` and sets `lease_expires_at = now() + AI_LEASE_MS`.                                                                                                                        |
| Who decides what runs           | Fixed code: every document → extractor; then run → narrative writer. No routing.                                                                                                                                                                                                                                                                   |
| Predefined vs dynamic           | **Predefined**. No LLM-driven control flow.                                                                                                                                                                                                                                                                                                        |
| Multiple agents                 | Two LLM components, fixed order.                                                                                                                                                                                                                                                                                                                   |
| Agents invoking agents          | No.                                                                                                                                                                                                                                                                                                                                                |
| Execution order                 | Documents sequential by `uploadedAt`; one run at a time per process; queue drained in a `while` loop.                                                                                                                                                                                                                                              |
| Sharing results                 | Typed in-memory objects (`AssessedDocument[]` → `ReportSnapshot` → `NarrativeInput`), persisted per document (`ai_document_extractions`) and per run (`report_snapshot`).                                                                                                                                                                          |
| Evaluating intermediate results | Deterministic: `assessExtraction`, `verifyEvidence`, injection scan, `compareWithDeclared`, `validateNarrative`. The model is never asked to judge itself.                                                                                                                                                                                         |
| Repeating based on results      | **No** automatic retry by design (ADR-0011 §7). Analyst can reprocess manually.                                                                                                                                                                                                                                                                    |
| Parallelism                     | None.                                                                                                                                                                                                                                                                                                                                              |
| Failures / incomplete results   | Per-document status → run status `SUCCEEDED` / `PARTIAL` / `FAILED` (`ALL_DOCUMENTS_FAILED`). Early fails: `INPUT_CHANGED` (fingerprint), `TOO_MANY_DOCUMENTS`, `DOCUMENT_INTEGRITY` (sha256 mismatch). Unexpected exception → `INTERNAL_ERROR`. Expired lease → `INTERRUPTED` (`failInterrupted`). `finish()` only updates a run still `RUNNING`. |
| Loop limits                     | Bounded by document count (`AI_MAX_DOCUMENTS_PER_RUN`), pages (`AI_MAX_PAGES_PER_DOCUMENT` → `TOO_LARGE`), cost (`AI_MAX_COST_USD_PER_RUN` → `SKIPPED_BUDGET`, checked before each call).                                                                                                                                                          |

### 4.2 `runToolAgent` — generic agent loop (`apps/api/src/common/ai/tool-agent.ts`)

- Model-driven tool loop: the model decides the next tool (dynamic **within one agent**).
- Tool calls of one response executed **sequentially**; unknown tool / thrown error → `tool_result` with `is_error: true`. Tool output clipped to 20 000 chars for the model, 2 000 for records.
- Stop reasons: `done` (`end_turn`), `max_turns`, `budget`, `refusal`, `max_tokens`, `error`. Budget checked **before** each request using the previous request's cost (history only grows, so the next request is at least as expensive).
- Prompt caching: system prompt with explicit `cache_control`, growing history with top-level automatic caching; cost computed with cache pricing (`cachedRequestCostUsd`).
- **No wall-clock timeout** for the whole loop; per request 120 s with `maxRetries: 1`.
- Thinking blocks returned unchanged in history (`messages.push({ role: 'assistant', content: response.content })`).

### 4.3 Scenario runner — role agents (`apps/api/agents/run-agents.ts`, `scenarios.ts`)

- Scenarios (`aprovacao-com-pendencia`, `divergencia-renda`, `atribuicao-e-cancelamento`) consist of **predefined sequential phases**; each phase hands one agent a natural-language goal.
- Agents never call each other. State flows through deterministic `after` hooks (e.g. `locateApplication` finds the application ID via the admin API and stores it in `ctx`); the next phase's task string interpolates it.
- Remaining budget passed to each phase (`maxCostUsd: maxUsd - agentCost`); phase skipped and check failed when budget is exhausted.
- After phases: deterministic `checks` plus `permissionProbes` (no model). Exit code 1 if any check fails.

### 4.4 Real trace — automatic AI analysis of an application

1. Analyst calls `POST /api/v1/applications/:id/start-review`. `ApplicationsService` commits `SUBMITTED → UNDER_REVIEW`, then `notifyStatusChange` invokes registered listeners after commit; listener errors are logged and swallowed (`apps/api/src/modules/applications/applications.service.ts:141-153`).
2. `AiAnalysisService.onStatusChange` (registered in `onModuleInit`) checks: AI enabled, target status `UNDER_REVIEW`, **no previous run** for this application → `enqueue(AUTO_FIRST_REVIEW)`. A transaction inserts a `QUEUED` run with `inputFingerprint` (document IDs + sha256 + model + prompt version), `applicationVersion`, `model`, `promptVersion`, `pipelineVersion`, `extractionSchemaVersion`, and records audit `ai_analysis.requested`. Unique violation (race) is ignored.
3. `AiAnalysisWorker.runOnce` → `failInterrupted()` → claim with lease → `process(runId)`.
4. `process` verifies the fingerprint is unchanged and the document count is within limit.
5. Per document: read bytes from storage → verify sha256 → `PdfJsTextReader.readPages` (text layer) → `countPages` → page/cost guard → `AnthropicExtractor.extract` (via `safeExtract`) → accumulate estimated cost (`requestCostUsd`) → `assessExtraction` (parse, strict requested-fields check, legibility, type, injection scan, `verifyEvidence`) → insert `aiDocumentExtraction`.
6. `AiAnalysisService.buildReport` → `compareWithDeclared(declared, assessed)` → findings → `buildTemplateReport`.
7. `composeNarrative` → `narrativeNeeded`? → budget? → `AnthropicNarrativeWriter.write` → `validateNarrative` → `NarrativeReport`.
8. `finish()` in a transaction: update run (status, tokens, cost, latency, snapshot) only if still `RUNNING`; audit `ai_analysis.completed` / `ai_analysis.failed`; log counters only.
9. Web: `AiAnalysisPanel` (`apps/web/src/features/ai-analysis/AiAnalysisPanel.tsx`) shows template + narrative + evidence + alerts with the disclaimer; `GET /ai-analyses/:runId` recomputes findings live against current declared data and flags `declaredDataChanged` / `stale`.
10. Analyst may give per-finding feedback (`PUT /ai-analyses/:runId/findings/:findingId/feedback`) and decides credit manually.

---

## 5. Agent Communication and Context Management

| Question                                      | Implemented reality                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How information passes between "agents"       | **No agent-to-agent communication.** Pipeline steps exchange typed TS objects; role-agent phases exchange data through script-owned `ctx` filled by deterministic hooks.                                                                                                                                                                                                     |
| Shared context                                | DB rows (run, extractions, snapshot) for the pipeline; `Context` object for scenarios. No shared conversational memory.                                                                                                                                                                                                                                                      |
| Conversation history persisted                | **No** for the builder: `AgentRunResult.toolCalls` exists in memory, but `executeBuilderRun` persists only summary, usage and insights — **the tool trace is discarded**. Role agents write their full trace to `var/agents/reports/<timestamp>.md                                                                                                                           | json` (local files). Extractor/narrative are single-shot (no history). |
| Isolated contexts                             | Yes — every LLM call / agent run starts empty.                                                                                                                                                                                                                                                                                                                               |
| How context is built                          | Extractor: system prompt + document block + field list. Narrative: system prompt + JSON of IDs/kinds. Builder: system prompt + one-line task; everything else pulled by tools. Role agents: role system prompt + phase task.                                                                                                                                                 |
| Structured outputs enforced                   | Extractor and narrative: **yes** (API `json_schema` + code re-validation). Builder `submit_insight`: JSON schema on the tool + manual validation in `run` (no `strict` tool flag). Role agent tools: JSON schemas, validated by the real API's DTOs.                                                                                                                         |
| Previous results influencing future decisions | Only via humans and guards: fingerprint staleness and `analysis-up-to-date` (409 unless `force`) prevent useless reprocessing; `onStatusChange` never auto-queues twice. **Analyst feedback only feeds metrics** (`AiMetricsService`); it never reaches prompts, datasets or the builder. The builder does not see its previous insights or their accepted/dismissed status. |
| Coordination mechanism                        | Application state machine (`application-state-machine.ts`) + DB job queue with lease (`ai_analysis_runs`) + partial unique indexes (one active run per application; one active builder run). No workflow engine.                                                                                                                                                             |

**Implemented vs. desirable (production-grade):**

- Desirable and missing: correlation IDs linking HTTP request → run → model call → tool call; persisted agent traces; durable job execution outside the web process with heartbeats; a feedback → eval-dataset loop; insight deduplication across runs.
- **Not needed** for this domain: shared conversational memory between agents, blackboard architectures, or agent handoffs in the credit path. The deterministic pipeline is the right coordination model for extraction → verification → comparison.

---

## 6. Tools and Integrations

### 6.1 Technology actually used

- **Anthropic Messages API** via `@anthropic-ai/sdk` `messages.create` — verified in `tool-agent.ts`, `anthropic-structured-call.ts`.
- **Custom tool calling** (own loop `runToolAgent`, tools defined by the project).
- **Structured outputs** via `output_config.format: { type: 'json_schema' }`; effort via `output_config.effort`.
- **Prompt caching** (builder and role agents only).
- **Not used** (verified by grep over all `package.json` files and source): Claude Agent SDK, MCP, Managed Agents, LangChain/LangGraph, OpenAI, OpenTelemetry, Prometheus client, Sentry.
- `.claude/commands/builder.md` and `init-agents-tests.md` are Claude Code slash commands for developers: they instruct Claude Code to show the cost ceiling, **ask for explicit authorization**, then run the CLI. They are not part of the product runtime.

### 6.2 Builder tools (`builder-agent.ts`)

| Tool             | Purpose                                | Input schema                                                                       | Output                    | Read/Write                                                              | Human approval                                  | Enforcement                                                                                                                                                                                                                                                                   |
| ---------------- | -------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_dir`       | List directory                         | `{ path? }`                                                                        | names, dirs with `/`      | Read                                                                    | No                                              | `RepositorySandbox.resolve`: realpath inside root, no absolute paths, hidden segments (`node_modules`, `.git`, `dist`, `var`, `generated`, `coverage`, `test-results`, `playwright-report`, `.turbo`, `.claude`) and secret-like names (`.env*` except `.env.example`, `*.pem | key | p12 | pfx`, `_secret_`) refused |
| `read_file`      | Read text file with line numbers       | `{ path, startLine?, endLine? }`                                                   | ≤ 400 lines               | Read                                                                    | No                                              | Same sandbox; ≤ 300 KB                                                                                                                                                                                                                                                        |
| `search_code`    | Case-insensitive regex over text files | `{ pattern, path? }`                                                               | ≤ 80 `file:line: snippet` | Read                                                                    | No                                              | Same sandbox; skips `pnpm-lock.yaml`, files > 300 KB. **Regex comes from the model and runs unbounded in the API process** (see §9)                                                                                                                                           |
| `submit_insight` | Record an insight                      | `{ title, category, priority, area, description, rationale, suggestion, files[] }` | "Insight N registrado."   | Writes to in-memory list; persisted to `builder_insights` at end of run | No (insights are advisory; admin reviews later) | Enum validation, min/max lengths, ≤ 15 per run, rejects titles starting with "teste", keeps only files that exist in the sandbox                                                                                                                                              |

Endpoint permissions: all `/builder/*` routes require `builder.manage` (admin only) — `BuilderController` class-level `@RequirePermissions`.

### 6.3 Role-agent tools (`apps/api/agents/roles.ts`)

All tools call the real API with the role's own session; **backend permissions are the enforcement layer**. The agent never sees passwords (sessions opened in code).

| Role                | Tools                                                                                                                                                                                                                                                                              | Effect              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| All (read)          | `list_applications`, `get_application`, `list_documents`, `list_issues`                                                                                                                                                                                                            | Read                |
| Operator            | `register_customer` (persona data fixed in code), `find_customer`, `create_application`, `attach_document` (agent picks the _kind_; content generated in code), `submit_application`, `resume_application`, `cancel_application`                                                   | Write (isolated DB) |
| Analyst / Analyst 2 | AI report reads (`get_ai_analysis`, `wait_for_ai_analysis`), `start_review`, `release_review`, `validate_document`, `reprocess_ai_analysis`, `give_finding_feedback`, `get_indicators`, `create_issue`, `request_information`, `resolve_issue`, `create_review`, `record_decision` | Write (isolated DB) |
| Deciding operator   | read tools + `list_reviews`, `record_decision`                                                                                                                                                                                                                                     | Write (isolated DB) |
| Admin               | `list_users`, `assign_application`, `list_audit_events`, `get_ai_metrics`, `get_dashboard`                                                                                                                                                                                         | Read + assign       |

Note (ADR-0012 §3): the analyst _agent_ records credit decisions **only in the disposable test database**. No product code path lets an LLM decide credit.

### 6.4 Extractor / narrative

No tools. The only "capability" is producing schema-bound JSON that code then verifies.

---

## 7. Credit Analysis Workflow

### 7.1 End-to-end flow

1. **Initiation (human):** operator registers a customer (`customers` module; CPF/CNPJ validated in `packages/shared/src/validators/cpf-cnpj.ts`) and creates an application in `DRAFT` with product type, requested amount, term, purpose, declared monthly income and commitments.
2. **Data collected:** customer identity/address/birth or foundation date; application financials; documents (identification, proof of address, proof of income, bank statement, other). Upload sniffs the real file type (`apps/api/src/modules/documents/file-type.ts`) and stores sha256.
3. **Submission:** `DRAFT → SUBMITTED` (operator).
4. **Review start:** analyst takes the review, `SUBMITTED → UNDER_REVIEW`. **First** entry triggers the AI run automatically (§4.4).
5. **AI support (asynchronous):** extraction → evidence verification → comparison with declared data → template report → optional narrative.
6. **Human analysis:** analyst validates each document manually (`document.validate`), reads deterministic indicators (`AnalysisService.indicators` → `computeIndicators`), opens issues / requests information (`UNDER_REVIEW → PENDING_INFORMATION`; operator resumes), writes a review (recommendation + notes + justification).
7. **Decision (human):** `AnalysisService.decide` requires `application.decide` (analyst, or operator with `canDecide`; admin **never** decides), application `UNDER_REVIEW`, a current review; creates `CreditDecision`, transitions to `APPROVED`/`REJECTED`, audits.

### 7.2 AI vs deterministic decisions

| Decision                                                    | Made by                                                                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Document type classification, field location, legibility    | **LLM** (extractor)                                                                                           |
| Whether an extracted value becomes a fact                   | **Code** (`verifyEvidence` + injection scan)                                                                  |
| Consistent / divergent / missing / ambiguous / unverifiable | **Code** (`compareWithDeclared`, exact comparison after formatting normalization, income vs gross **or** net) |
| Report content and ordering                                 | **Code** (`buildTemplateReport`)                                                                              |
| Narrative wording                                           | **LLM**, accepted only if `validateNarrative` passes                                                          |
| Indicators                                                  | **Code** (`computeIndicators`), declared values only, disclaimer                                              |
| Risk evaluation                                             | **None implemented.** No score, no policy engine. Indicators are explicitly "not a credit policy".            |
| Approve / reject                                            | **Human only** (permission + state machine)                                                                   |

### 7.3 Persistence, explainability and traceability

- Per run: model, prompt version, pipeline version, extraction schema version, fingerprint, application version, tokens, estimated cost, latency, trigger, requester, status, error code, frozen `report_snapshot` (findings + template + narrative).
- Per document: status, detected type, type match, text layer presence, injection alert/patterns/model flag, every field with model value, page, quote, evidence check result and reason, accepted value, schema errors.
- Audit events: `ai_analysis.requested|completed|failed|purged|feedback`, without extracted values or comments.
- Explainability is **good**: every accepted fact has page + verified quote; every rejection has a reason code; narrative sentences carry refs to findings.

### 7.4 Safeguards against hallucinated financial information [Implemented]

- A value is a fact only if the quote exists on the cited page, the value is inside the quote, the closest preceding label belongs to the field, the value parses strictly, and no conflicting labelled value exists anywhere in the document (`packages/shared/src/ai/evidence.ts`).
- Deterministic injection scan over the text layer (`packages/shared/src/ai/injection.ts`); a hit discards **all** values of that document (`rejectedBy: 'document-flagged'`).
- Narrative cannot contain numbers; values are injected by code via placeholders.
- AI never writes application data, document validation, reviews or decisions.

### 7.5 Issues and risks identified

| #   | Area        | Issue                                                                                                                                                                                                                                                                                                                   | Evidence                                         |
| --- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| C1  | Privacy     | Full documents (PII: CPF, income, address) are sent to the provider. "Synthetic data only" is a **policy**; nothing in code classifies data or blocks real data. `AI_PROVIDER=anthropic` is allowed in production.                                                                                                      | `anthropic-extractor.ts` `sourceBlock`; `env.ts` |
| C2  | Reliability | Images and scanned PDFs have no text layer → every field is `UNVERIFIABLE`; the injection scan cannot run on them (only the model's own flag, which does not discard values).                                                                                                                                           | `verifyEvidence`, `assessExtraction`             |
| C3  | Reliability | Lease is set once at claim and **never renewed**. Worst case (15 docs × 60 s timeout × 2 attempts + narrative) ≫ default 5 min lease. Harmless with one process; with multiple API instances another instance would mark a live run `INTERRUPTED`, and the finished result would be discarded after its cost was spent. | `runOnce`, `failInterrupted`, `finish`           |
| C4  | Cost        | Budget is checked **before** each document; one document can overshoot `AI_MAX_COST_USD_PER_RUN`. No global/daily cap: an assigned analyst can repeatedly reprocess with `force: true`.                                                                                                                                 | `process`, `AiAnalysisService.request`           |
| C5  | Cost        | `requestCostUsd` returns 0 for an unpriced model, which would silently disable the cost guard if the allow-list and pricing table diverge. Mitigated today by `ALLOWED_AI_MODELS` + `AI_MODEL_PRICING` keyed by the same type.                                                                                          | `packages/shared/src/ai/run.ts:74`               |
| C6  | Financial   | Exact comparison with zero tolerance: legitimate rounding/formatting differences become divergences (documented as accepted trade-off, ADR-0011 consequences).                                                                                                                                                          | `comparison.ts`                                  |
| C7  | Reliability | AI worker runs inside the HTTP API process; a long run shares the event loop and lifecycle with request handling.                                                                                                                                                                                                       | `AiAnalysisWorker` (`OnApplicationBootstrap`)    |
| C8  | Process     | Reviews requesting information are accepted without an open issue (reported by role agents, ADR-0012, not fixed). Audit filter by application misses events stored on other entities.                                                                                                                                   | ADR-0012 "Primeiras rodadas reais"               |

---

## 8. System Improvement Agent (Builder)

| Question                      | Finding                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What it can access            | Repository files under `BUILDER_SOURCE_DIR` (default: repo root) via sandboxed read-only tools. Hidden: dependencies, build output, `var/`, generated Prisma client, `.git`, `.claude`, `.env*` (except `.env.example`), key files, names containing "secret".                                                        |
| Actual application data?      | **No.** No DB access, no API access, no documents, no runs, no feedback.                                                                                                                                                                                                                                              |
| Metrics or logs?              | **No.** It cannot read `ai-metrics`, `AiFindingFeedback`, audit events, logs, role-agent reports (`var/` hidden) or eval results beyond committed `baseline.json`.                                                                                                                                                    |
| How it finds improvements     | LLM reading of README/docs/folder structure, then targeted reads and regex searches, guided by the system prompt (categories: feature, UX, quality, performance, security, observability, accessibility, docs).                                                                                                       |
| Actionable tasks?             | Produces structured **insights** (title, category, priority, area, description, rationale, suggestion, files) shown at `/admin/insights`; admin can mark `ACCEPTED` / `DISMISSED` / `NEW`. It does **not** create tickets, branches, PRs or code changes, and the CLI command explicitly forbids auto-implementation. |
| Recommendations validated?    | Only structurally (enums, lengths, file existence, no "teste" titles). **No factual validation** of claims, no dedup against previous insights or ADRs (the prompt asks the model not to repeat decisions, but it is not enforced). Admin review is the only quality gate.                                            |
| Interaction with other agents | None. Does not see role-agent reports, AI metrics or analyst feedback.                                                                                                                                                                                                                                                |
| Continuous analysis?          | **No.** Triggered only explicitly: admin web button (`POST /builder/runs`) or `/builder` CLI with `--confirm`. No scheduler, no event triggers, no diff-based incremental mode, no memory across runs.                                                                                                                |

**Operational characteristics**

- One active run at a time (partial unique index; `BuilderBusyError` → 409).
- Web runs execute fire-and-forget inside the API process (`BuilderService.start` → `executeBuilderRun`); on module init, all `WEB` runs left `QUEUED`/`RUNNING` are marked `FAILED/interrupted` — in a multi-instance deployment this would kill another instance's live run.
- Insights are persisted only at the end of the run; a crash loses all of them.
- Tool-call trace is not persisted.
- Sends repository source code to the provider in **any** environment where it is enabled, including production (ADR-0012 §4, accepted for this repo).
- Recorded results (ADR-0012): first real run US$ 0.31 (no caching, 2.47 M input tokens, overshot ceiling, 3 "test" insights); after fixes, US$ 0.021 with 6 concrete insights, one of which found a real bug (ordering after `take: 200`).

**Verdict:** a useful, safely sandboxed **on-demand static code reviewer**. It is not a continuous system-analysis agent and does not analyze how the product actually behaves.

---

## 9. Reliability, Observability and Security

### 9.1 Observability

| Item                                  | Status                                                                                                                                                                                             | Evidence                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Logging                               | [Implemented] pino with redaction of cookies, auth headers, passwords, tokens, `documentNumber`, `email`, `phone`; request bodies and query strings never logged; request ID                       | `apps/api/src/common/logging.ts`, `request-context.middleware.ts` |
| Tracing                               | **Not implemented** (no OpenTelemetry, no spans across request → run → model call)                                                                                                                 | grep                                                              |
| AI execution history                  | [Implemented] `ai_analysis_runs`, `ai_document_extractions`, audit events                                                                                                                          | schema, worker                                                    |
| Builder execution history             | [Partial] `builder_runs` with summary/usage/status; **no tool trace**                                                                                                                              | `builder-runner.ts`                                               |
| Role agents history                   | [Implemented, local files] `var/agents/reports/`                                                                                                                                                   | `run-agents.ts`                                                   |
| Token usage                           | [Implemented] per document, per run, per builder run                                                                                                                                               | worker, runner                                                    |
| Model costs                           | [Implemented] estimated from list prices (`AI_MODEL_PRICING`), aggregated in `GET /ai-metrics` (admin): totals, per-run avg/max, per version, narrative status, feedback incorrect rate by subject | `ai-metrics.service.ts`, `packages/shared/src/ai/metrics.ts`      |
| Alerting / dashboards for AI failures | **Not implemented**                                                                                                                                                                                | —                                                                 |
| Metrics export (Prometheus etc.)      | **Not implemented**                                                                                                                                                                                | grep                                                              |

### 9.2 Reliability controls

| Control                   | Status                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Timeouts                  | Per request (`AI_REQUEST_TIMEOUT_MS`; 120 s for agents). No overall wall-clock limit for `runToolAgent` or for a pipeline run.             |
| Retries                   | SDK `maxRetries: 1` only; no application retry (deliberate).                                                                               |
| Idempotency / concurrency | One active run per application and one active builder run (DB partial unique indexes); `SKIP LOCKED` claims; `finish()` guarded by status. |
| Lease / recovery          | Lease without heartbeat (C3); interrupted runs fail, never resume.                                                                         |
| Rate limits               | Login only (`LoginThrottleGuard`). No limit on AI reprocessing or builder starts beyond "one active at a time".                            |
| Error handling            | Typed provider errors; ports never throw; failures never block the human flow (integration-tested).                                        |
| Fallback                  | `AI_PROVIDER=disabled` → nothing queued, manual request returns 503, human flow unchanged (integration-tested).                            |

### 9.3 Security

| Control                     | Status                                                                                                                                                                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authentication              | Session cookie httpOnly, `COOKIE_SECURE` forced in production, argon2, session TTL, login throttle, forced password change.                                                                                                                                                                            |
| Authorization               | Global default-deny guard (`AccessGuard`): routes without access metadata are refused; permission matrix in shared; admin cannot decide credit (segregation); service-level checks (assignee only for reprocess/feedback; visibility hides drafts from analysts → 404).                                |
| CSRF                        | `X-Requested-With` header required on mutations (`apps/api/src/common/http/csrf.guard.ts`).                                                                                                                                                                                                            |
| HTTP hardening              | `helmet`, `x-powered-by` disabled, CORS disabled (same origin).                                                                                                                                                                                                                                        |
| Data isolation              | Single-tenant. Role agents use an isolated DB; tests force `AI_PROVIDER=disabled`.                                                                                                                                                                                                                     |
| Prompt-injection protection | Extractor: no tools, schema-bound output, deterministic scan + model flag, flagged documents yield no facts. Narrative: never sees documents or file names. Builder: "file content is data" instruction only; tools are read-only, so blast radius is limited to misleading insights or wasted budget. |
| Tool restrictions           | Least privilege per agent; builder sandbox (realpath, hidden segments, secret names); role agents limited to their session's permissions.                                                                                                                                                              |
| Human-in-the-loop           | Credit decision always human; AI report labelled "not a review or decision"; builder insights require admin review; paid CLI runs require `--confirm` and the Claude Code commands require explicit authorization each time.                                                                           |
| Retention                   | Extractions, snapshots and feedback purged after `AI_RETENTION_DAYS` (default 90); audit keeps metadata only.                                                                                                                                                                                          |

### 9.4 Security concerns and production-readiness gaps

1. **PII to external provider without technical enforcement** (C1).
2. **Builder enabled in production** by design: an admin click sends source code to the provider and runs an agent inside the API process.
3. **ReDoS / event-loop blocking in the builder:** `search_code` compiles a model-supplied pattern with `new RegExp(pattern, 'i')` and runs it synchronously over every line of the repository inside the API process. A catastrophic pattern (possibly induced by injected text in a repository file) can stall all HTTP traffic.
4. **No global spend cap** across runs/users/day for AI analysis or builder.
5. **In-process background work** (AI worker and builder) without heartbeats; multi-instance unsafe (`failInterruptedBuilderRuns` on boot, unrenewed AI lease).
6. **No deployment artifacts**, secrets management, backups or local-FS storage replacement.
7. **System actions audited with `actorId: null`** — acceptable, but there is no service identity distinguishing worker vs builder vs purge beyond the action name.

---

## 10. Testing and Quality

### 10.1 Inventory (approximate, by regex count of `it(`/`test(`)

| Layer                                             | Files | ~Cases   | Notes                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------- | ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shared unit (`packages/shared`)                   | 16    | ~107     | Evidence (13), narrative validator (14), normalize (10), comparison (9), state machine, permissions, indicators, CPF/CNPJ, injection (1)                                                                                                                                                                                                                                                               |
| API unit (`apps/api/src`)                         | 15    | ~55      | `tool-agent.spec.ts` (5), `builder-agent.spec.ts` (3), assess-extraction (10), compose-narrative (4), extractor (2), narrative writer (1), PDF reader (2), env, password, storage, audit, file type                                                                                                                                                                                                    |
| Evals in unit run (`apps/api/evals/eval.spec.ts`) | 1     | 16       | Dataset coverage of roadmap §15 scenarios, recorded replay metrics, **regression fingerprint gate** vs `baseline.json`                                                                                                                                                                                                                                                                                 |
| Seed                                              | 1     | 11       | Synthetic seed                                                                                                                                                                                                                                                                                                                                                                                         |
| API integration (real Postgres)                   | 12    | ~109     | `ai-analysis.int-spec.ts` (16): auto trigger, evidence → facts, narrative rejection, no re-trigger, reprocess rules, staleness, read permissions, feedback, metrics, PARTIAL/FAILED, interrupted, purge, write-once, single active run, TOO_LARGE, SKIPPED_BUDGET, disabled mode. `builder.int-spec.ts` (3). Plus auth, applications, analysis, documents, customers, users, audit, schema enum parity |
| Web (Vitest + Testing Library)                    | 12    | ~67      | AI panel (10), AI metrics (2), insights page (4), routing, pages                                                                                                                                                                                                                                                                                                                                       |
| E2E (Playwright)                                  | 2     | 3        | Main flow; AI analysis with recorded provider                                                                                                                                                                                                                                                                                                                                                          |
| **Total**                                         | ~59   | **~350** |                                                                                                                                                                                                                                                                                                                                                                                                        |

### 10.2 Mocking strategy

- `RecordedExtractor` / `DirectoryRecordedExtractor` (answers keyed by document sha256) and `DeterministicNarrativeWriter` (optional `script` to force violations).
- Scripted fake Anthropic clients for `runToolAgent` and the builder.
- `capturingClient` in the regression harness captures exact request params without network to fingerprint prompts/schemas.
- Test environment forces `AI_PROVIDER=disabled` and an empty key (`apps/api/test/load-test-env.ts`).

### 10.3 Evaluation mechanisms

- Synthetic dataset generator (`apps/api/evals/dataset/`), metrics (field accuracy, evidence validity, status accuracy, safe fallback, injection alert, finding accuracy, unsupported accepted, false/missed divergences, cost per document), narrative eval.
- Paid real-model runs (`eval:ai`, `eval:narrative`) only with explicit authorization; baseline recorded only if no metric worsens.
- Committed baseline (extraction, Haiku 5.5, effort medium): field accuracy 120/120, evidence validity 79/82, status accuracy 22/24, safe fallback 1/2, injection alert 3/3, finding accuracy 36/36, 0 unsupported accepted, 0 false/missed divergences, ~US$ 0.00066 per document.

### 10.4 Coverage

Not measurable: no coverage provider configured in any Vitest config.

### 10.5 Important missing tests

1. **No eval for the builder** (insight precision, hallucinated file references, dedup, injection resilience with a seeded malicious file).
2. **No automated tests for role-agent scenarios/checks** themselves (only run manually, paid).
3. `injection.spec.ts` has a single case — the detector deserves a broader adversarial corpus (obfuscation, English/Portuguese mixes, false-positive corpus of legitimate documents).
4. No test for **lease expiry during a live run in a second worker** (multi-instance behaviour).
5. No test for `search_code` with pathological regex or for symlink handling in `RepositorySandbox.search`.
6. No load/latency tests for the worker under many queued runs.
7. No contract test that `AI_MODEL_PRICING` covers every model in `ALLOWED_AI_MODELS` (type-level only).
8. Real-model evals are not scheduled (by design: cost approval), so model drift between baseline runs is undetected.

---

## 11. Architecture Assessment

| Dimension            | Assessment          | Justification (evidence)                                                                                                                                                                                                                                                  |
| -------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent design         | **Intermediate**    | Clear single responsibilities, explicit prompts with versioning, least-privilege tools, closed model list (`run.ts`). But the only true agents are engineering tools (builder, role agents); product AI is single-shot calls.                                             |
| Orchestration        | **Basic**           | Fixed sequential pipeline in `AiAnalysisWorker.process`; scripted phases in `run-agents.ts`; no dynamic routing, planning or parallelism. Appropriate for the credit domain by design (ADR-0011).                                                                         |
| Agent communication  | **Not implemented** | No agent-to-agent messages; data passes through typed objects/DB rows or script-owned `ctx`.                                                                                                                                                                              |
| Context management   | **Basic**           | Single-shot calls with minimal, deliberately restricted inputs (good for safety: `buildNarrativeInput`); builder in-memory history with caching; no persisted conversations or cross-run memory.                                                                          |
| Tool integration     | **Intermediate**    | Custom tools with JSON schemas, sandbox (`RepositorySandbox`), role-bound sessions, error-as-tool-result. Missing: `strict` tool schemas, tool-level timeouts, persisted tool traces, safe regex.                                                                         |
| Autonomy             | **Basic**           | Everything is human-triggered (status change, button, CLI with `--confirm`). No scheduled or self-initiated work. Correct for credit decisions.                                                                                                                           |
| Reliability          | **Intermediate**    | Typed errors, never-throwing ports, `SKIP LOCKED` queue, DB-enforced single active run, integrity checks, cost/page guards, safe fallback. Gaps: no lease heartbeat, in-process workers, no wall-clock limit, budget overshoot by one call.                               |
| Observability        | **Intermediate**    | Rich run/extraction records, audit events, redacted structured logs, admin metrics endpoint with cost and feedback. Missing: tracing, alerting, builder tool trace, metrics export.                                                                                       |
| Security             | **Intermediate**    | Strong for document AI (evidence verification, injection handling, narrative validator) and RBAC (default deny, segregation, CSRF, helmet). Gaps: PII to provider without enforcement, builder in production, model-controlled regex in API process, no global spend cap. |
| Testing              | **Intermediate**    | ~350 cases, real-DB integration tests for every AI invariant, recorded-provider E2E, offline eval with CI regression fingerprint gate (advanced practice for the pipeline). No coverage, no builder/role-agent evals, thin injection corpus.                              |
| Production readiness | **Basic**           | Local-only infra, no Dockerfile/IaC, filesystem storage, workers in web process, synthetic-data-only policy, single allowed model.                                                                                                                                        |

---

## 12. Prioritized Evolution Roadmap

Principle: **do not add agents to the credit decision path.** ADR-0011's deterministic pipeline is the correct architecture for extraction → verification → comparison. Agentic capabilities belong in engineering tooling and, later, in a read-only internal assistant.

### P0 — Critical architectural / security issues (before any real deployment)

1. **Enforce the data policy in code.** Add an explicit `AI_DATA_CLASSIFICATION` (or equivalent) gate: refuse `AI_PROVIDER=anthropic` in production unless a deliberate flag confirms an approved provider contract (e.g. zero data retention) or anonymization is in place. _Why:_ C1; today a config change sends real PII to a third party.
2. **Disable the builder outside development by default** (env flag, refused in production unless explicitly enabled) and move execution out of the API process. _Why:_ source exfiltration risk and shared event loop.
3. **Remove unbounded model-supplied regex.** Use literal search, a linear-time engine (RE2), or a worker thread with a timeout for `search_code`. _Why:_ §9.4 item 3 — a single pattern can stall the API.
4. **Global spend cap** (per day / per user) for AI analysis and builder, checked before enqueueing and before each call; rate-limit `POST /applications/:id/ai-analyses` with `force` and `POST /builder/runs`. _Why:_ C4.
5. **Lease heartbeat or worst-case lease** for `AiAnalysisWorker`, and scope `failInterruptedBuilderRuns` to runs owned by the booting instance (instance ID + lease). _Why:_ C3; required before running more than one API instance.

### P1 — Essential improvements to the agentic architecture

1. **Persist agent traces** (tool name, input hash/summary, ok/error, latency, tokens per turn) for builder runs; add correlation IDs across HTTP → run → model call. _Why:_ debuggability and cost attribution; data already exists in `AgentRunResult.toolCalls`.
2. **Separate worker process** (same codebase, different entrypoint) for AI analysis and builder runs. _Why:_ isolation, scaling, safe deploys.
3. **Make the builder data-aware with read-only tools:** previous insights with status (dedupe, learn from dismissals), aggregated `ai-metrics`, feedback incorrect-rate by subject, latest role-agent report summary, latest eval metrics. _Why:_ turns a static code reviewer into a product-improvement analyst grounded in observed behaviour; no new agent needed.
4. **Insight validation:** deterministic dedup (title/file similarity vs. open insights), require at least one cited file, optionally a second cheap verification pass that checks cited lines exist. _Why:_ admin review time and trust.
5. **Close the feedback loop:** findings marked "incorrect" by analysts become candidate eval cases (after human curation, synthetic re-creation). _Why:_ §15 quality measurement currently stops at a counter.
6. **Wall-clock limits** for `runToolAgent` and pipeline runs; `strict` tool schemas where supported. _Why:_ bounded latency and stronger structured outputs.
7. **Text layer for images/scanned PDFs** via local OCR, so `verifyEvidence` and the injection scan apply. _Why:_ C2 — today these documents produce no verified facts.
8. **Broaden tests:** injection corpus (positive and false-positive), builder eval on a fixture repo with seeded issues and a seeded malicious file, multi-worker lease test, coverage reporting.

### P2 — Advanced multi-agent capabilities (only with demonstrated need)

1. **Internal operations assistant** (roadmap §17.5): a tool-using agent acting **under the logged-in user's session** with read-only tools over the existing API (search applications, explain status/history, summarize AI report). Reuse `runToolAgent` and the role-agent tool pattern; permissions stay in the backend. _Why:_ real user value with low risk; must pass the roadmap §18 checklist first.
2. **Builder ↔ role-agent collaboration via artifacts, not chat:** builder proposes a scenario for a suspected UX issue; a human approves; role agents run it; results feed the builder's next run. _Why:_ validates insights against real behaviour. Coordinate through DB records and human approval, not agent handoffs.
3. **Bounded parallel extraction** (e.g. concurrency 2–3) with the same per-run budget. _Why:_ latency for applications with many documents; keep cost predictability.
4. **Scheduled builder runs** on main-branch changes, diff-focused, with a monthly budget. _Why:_ continuous analysis without manual triggers — only after P0 items 2–4.

### P3 — Experimental

1. Second-opinion extraction for `UNVERIFIABLE` fields (different prompt/model, agreement shown as a hint, never as a fact).
2. MCP server exposing the read-only CreditFlow API for internal developer assistants (Claude Code), reusing role-scoped sessions.
3. Automatic generation of role-agent scenarios from the state machine (coverage of transitions × roles), with deterministic checks derived from `TRANSITIONS`.
4. Anomaly/fraud signals (roadmap §17.6) as deterministic rules first; LLM only to explain flagged cases.

**Explicitly not recommended:** splitting extraction/comparison/report into separate autonomous agents, LLM-based routing of the credit pipeline, or any AI-generated approval/score. These add cost, non-determinism and regulatory risk without benefit over the current design.

---

## 13. Architecture Diagrams

### 13.1 Overall system architecture

```mermaid
flowchart LR
  subgraph Browser
    WEB[React SPA<br/>apps/web]
  end
  subgraph API["NestJS API process (apps/api)"]
    GUARD[AccessGuard + CSRF + helmet]
    MODS[Domain modules<br/>customers / applications / documents<br/>analysis / audit / users / dashboard]
    AIS[AiAnalysisService]
    AIW[AiAnalysisWorker<br/>poll + SKIP LOCKED]
    BLD[BuilderService<br/>runBuilderAgent]
  end
  subgraph Shared["packages/shared"]
    SM[State machine + permissions]
    GUARDS[Evidence / injection / comparison<br/>report / narrative validator]
  end
  DB[(PostgreSQL<br/>data + job queue + audit)]
  FS[(Local FS<br/>documents)]
  REPO[(Repository source<br/>BUILDER_SOURCE_DIR)]
  ANT[Anthropic Messages API<br/>claude-haiku-5-5]
  CLI[CLI: agents/run-agents.ts<br/>agents/run-builder.ts]
  ISO[(creditflow_agents DB<br/>+ API :3200)]

  WEB -->|cookie session| GUARD --> MODS
  GUARD --> AIS
  GUARD --> BLD
  MODS -->|status change listener| AIS
  AIS --> DB
  AIW --> DB
  AIW --> FS
  AIW -->|extract / narrative| ANT
  AIW --> GUARDS
  MODS --> SM
  BLD -->|read-only tools| REPO
  BLD -->|tool loop| ANT
  BLD --> DB
  MODS --> DB
  MODS --> FS
  CLI -->|role agents via REST| ISO
  CLI --> ANT
  CLI -->|builder CLI| DB
```

### 13.2 Agent orchestration and communication (as implemented)

```mermaid
flowchart TB
  subgraph Product["Credit AI pipeline (no agents, fixed order)"]
    Q[Queued run] --> W[AiAnalysisWorker.process]
    W --> E1[Extractor call<br/>doc 1] --> A1[assessExtraction<br/>verifyEvidence + injection scan]
    W --> E2[Extractor call<br/>doc N] --> A2[assessExtraction]
    A1 --> C[compareWithDeclared]
    A2 --> C
    C --> T[buildTemplateReport]
    T --> N[Narrative call<br/>IDs + kinds only]
    N --> V[validateNarrative]
    V --> S[(report_snapshot)]
  end

  subgraph Eng["Engineering agents (runToolAgent loop)"]
    B[Builder agent] -->|list_dir / read_file / search_code| R[(Repo sandbox)]
    B -->|submit_insight| I[(builder_insights)]
    H[(Admin review)] --> I
    SC[Scenario script] -->|phase task| OP[Operator agent]
    SC -->|phase task + ctx ids| AN[Analyst agent]
    SC -->|phase task| DO[Deciding operator agent]
    SC -->|phase task| AD[Admin agent]
    OP & AN & DO & AD -->|role-scoped REST tools| API2[(Isolated API + DB)]
    SC -->|deterministic checks + probes| API2
  end

  Product -. no link .- Eng
```

### 13.3 Credit analysis execution flow

```mermaid
sequenceDiagram
  actor Op as Operator
  actor An as Analyst
  participant API as API (ApplicationsService)
  participant AIS as AiAnalysisService
  participant DB as PostgreSQL
  participant W as AiAnalysisWorker
  participant LLM as Anthropic API
  participant SH as shared guards

  Op->>API: create customer, application (DRAFT), upload documents
  Op->>API: submit (DRAFT→SUBMITTED)
  An->>API: start review (SUBMITTED→UNDER_REVIEW)
  API->>AIS: onStatusChange (after commit)
  AIS->>DB: insert run QUEUED (+fingerprint, versions) + audit
  W->>DB: claim run (SKIP LOCKED, lease)
  loop each document (sequential)
    W->>W: sha256 check, text layer, page/cost guard
    W->>LLM: extract (json_schema, no tools)
    LLM-->>W: fields + page + quote
    W->>SH: assessExtraction / verifyEvidence / injection scan
    W->>DB: insert ai_document_extraction
  end
  W->>SH: compareWithDeclared + buildTemplateReport
  W->>LLM: narrative (IDs + kinds only)
  LLM-->>W: sentences + refs
  W->>SH: validateNarrative (reject all on any violation)
  W->>DB: finish run + snapshot + audit
  An->>API: read AI report (support only), validate documents, indicators
  An->>API: issues / review (parecer)
  An->>API: decide APPROVED/REJECTED (human, permission-checked)
```

---

## 14. Important Code References

| Concern                   | File                                                                                                  | Function / class                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Agent loop                | `apps/api/src/common/ai/tool-agent.ts`                                                                | `runToolAgent`, `cachedRequestCostUsd`, `AgentTool`                                                |
| Structured single call    | `apps/api/src/modules/ai-analysis/provider/anthropic-structured-call.ts`                              | `structuredCall`, `providerErrorCode`                                                              |
| AI module wiring          | `apps/api/src/modules/ai-analysis/ai-analysis.module.ts`                                              | `clientFactory`, `extractorFactory`, `narrativeFactory`                                            |
| Pipeline coordinator      | `apps/api/src/modules/ai-analysis/ai-analysis.worker.ts`                                              | `AiAnalysisWorker.runOnce`, `process`, `failInterrupted`, `finish`, `purgeExpired`                 |
| Enqueue / read / feedback | `apps/api/src/modules/ai-analysis/ai-analysis.service.ts`                                             | `onStatusChange`, `request`, `get`, `giveFeedback`, `currentFingerprint`, `buildReport`            |
| AI endpoints              | `apps/api/src/modules/ai-analysis/ai-analysis.controller.ts`                                          | `AiAnalysisController`                                                                             |
| AI metrics                | `apps/api/src/modules/ai-analysis/ai-metrics.service.ts`                                              | `AiMetricsService.metrics`                                                                         |
| Extractor                 | `apps/api/src/modules/ai-analysis/extraction/anthropic-extractor.ts`                                  | `AnthropicExtractor`, `EXTRACTION_PROMPT_VERSION`                                                  |
| Extraction assessment     | `apps/api/src/modules/ai-analysis/extraction/assess-extraction.ts`                                    | `assessExtraction`, `skippedAssessment`                                                            |
| Narrative                 | `apps/api/src/modules/ai-analysis/narrative/anthropic-narrative-writer.ts`, `compose-narrative.ts`    | `AnthropicNarrativeWriter`, `composeNarrative`                                                     |
| PDF text                  | `apps/api/src/modules/ai-analysis/text/pdfjs-text-reader.ts`                                          | `PdfJsTextReader`                                                                                  |
| Evidence verification     | `packages/shared/src/ai/evidence.ts`                                                                  | `verifyEvidence`, `findLabelledValues`                                                             |
| Injection detector        | `packages/shared/src/ai/injection.ts`                                                                 | `scanForEmbeddedInstructions`                                                                      |
| Comparison                | `packages/shared/src/ai/comparison.ts`                                                                | `compareWithDeclared`                                                                              |
| Template report           | `packages/shared/src/ai/report.ts`                                                                    | `buildTemplateReport`, `REPORT_DISCLAIMER`                                                         |
| Narrative validator       | `packages/shared/src/ai/narrative.ts`                                                                 | `buildNarrativeInput`, `validateNarrative`, `deterministicNarrative`                               |
| Models and pricing        | `packages/shared/src/ai/run.ts`                                                                       | `ALLOWED_AI_MODELS`, `AI_MODEL_PRICING`, `requestCostUsd`                                          |
| Builder agent             | `apps/api/src/modules/builder/builder-agent.ts`                                                       | `runBuilderAgent`, `RepositorySandbox`                                                             |
| Builder runs              | `apps/api/src/modules/builder/builder-runner.ts`                                                      | `queueBuilderRun`, `executeBuilderRun`, `failInterruptedBuilderRuns`                               |
| Builder API               | `apps/api/src/modules/builder/builder.service.ts`, `builder.controller.ts`                            | `BuilderService`, `BuilderController`                                                              |
| Builder contracts         | `packages/shared/src/builder.ts`                                                                      | `INSIGHT_LIMITS`, enums                                                                            |
| Role agents               | `apps/api/agents/run-agents.ts`, `roles.ts`, `scenarios.ts`, `environment.ts`                         | `operatorTools`, `analystTools`, `adminTools`, `SCENARIOS`, `permissionProbes`, `startIsolatedApi` |
| Builder CLI               | `apps/api/agents/run-builder.ts`                                                                      | —                                                                                                  |
| Status events             | `apps/api/src/modules/applications/applications.service.ts`                                           | `onStatusChange`, `notifyStatusChange`                                                             |
| Human decision            | `apps/api/src/modules/analysis/analysis.service.ts`                                                   | `decide`, `indicators`, `createReview`                                                             |
| State machine             | `packages/shared/src/application-state-machine.ts`                                                    | `TRANSITIONS`, `availableActions`                                                                  |
| Permissions               | `packages/shared/src/permissions.ts`                                                                  | `ROLE_PERMISSIONS`, `effectivePermissions`                                                         |
| Access guard              | `apps/api/src/modules/auth/access.guard.ts`                                                           | `AccessGuard`                                                                                      |
| Env validation            | `apps/api/src/config/env.ts`                                                                          | `validateEnv`                                                                                      |
| Logging redaction         | `apps/api/src/common/logging.ts`                                                                      | `LOG_REDACT_PATHS`, `buildLoggerParams`                                                            |
| Regression gate           | `apps/api/evals/harness/regression.ts`, `apps/api/evals/eval.spec.ts`, `apps/api/evals/baseline.json` | `extractionFingerprint`, `narrativeFingerprint`, `regressions`                                     |
| AI integration tests      | `apps/api/test/integration/ai-analysis.int-spec.ts`, `builder.int-spec.ts`                            | —                                                                                                  |
| Decisions                 | `docs/decisions/ADR-0011-ia-apoio-ao-analista.md`, `ADR-0012-agentes-de-teste-e-builder.md`           | —                                                                                                  |
| Product/agentic roadmap   | `CREDITFLOW-PROJECT-AND-AGENTIC-ROADMAP.md` (§§11–19)                                                 | —                                                                                                  |
