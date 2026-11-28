-- CreateEnum
CREATE TYPE "AgentRequestStatus" AS ENUM ('QUEUED', 'PLANNING', 'RUNNING', 'CONSOLIDATING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AgentTaskStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AgentFindingSeverity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW');

-- CreateEnum
CREATE TYPE "AgentFindingCategory" AS ENUM ('ARCHITECTURE', 'SECURITY', 'PERFORMANCE', 'QUALITY', 'TESTING', 'OPERATIONS', 'DOCUMENTATION');

-- CreateEnum
CREATE TYPE "RecommendationDecision" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'DEFERRED');

-- CreateTable
CREATE TABLE "agent_requests" (
    "id" UUID NOT NULL,
    "prompt" TEXT NOT NULL,
    "status" "AgentRequestStatus" NOT NULL DEFAULT 'QUEUED',
    "requested_by_id" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "max_cost_usd" DECIMAL(12,6) NOT NULL,
    "max_tasks" INTEGER NOT NULL,
    "max_turns_per_task" INTEGER NOT NULL,
    "timeout_ms" INTEGER NOT NULL,
    "plan_source" TEXT,
    "plan_summary" TEXT,
    "report" JSONB,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "error_code" TEXT,
    "cancel_requested_at" TIMESTAMPTZ(3),
    "cancel_requested_by_id" UUID,
    "lease_expires_at" TIMESTAMPTZ(3),
    "queued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "agent_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_tasks" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "agent_key" TEXT NOT NULL,
    "agent_version" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "status" "AgentTaskStatus" NOT NULL DEFAULT 'PENDING',
    "stop_reason" TEXT,
    "error_code" TEXT,
    "summary" TEXT,
    "turns" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "agent_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_tool_calls" (
    "id" BIGSERIAL NOT NULL,
    "task_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "tool" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "output_chars" INTEGER NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_tool_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_findings" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "ref" TEXT NOT NULL,
    "agent_key" TEXT NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "category" "AgentFindingCategory" NOT NULL,
    "severity" "AgentFindingSeverity" NOT NULL,
    "area" VARCHAR(80) NOT NULL,
    "description" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "recommendation" TEXT NOT NULL,
    "files" TEXT[],
    "decision" "RecommendationDecision" NOT NULL DEFAULT 'PENDING',
    "decision_note" VARCHAR(500),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_findings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_requests_queued_at_idx" ON "agent_requests"("queued_at");

-- CreateIndex
CREATE INDEX "agent_requests_status_idx" ON "agent_requests"("status");

-- CreateIndex
CREATE UNIQUE INDEX "agent_tasks_request_id_seq_key" ON "agent_tasks"("request_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "agent_tool_calls_task_id_seq_key" ON "agent_tool_calls"("task_id", "seq");

-- CreateIndex
CREATE INDEX "agent_findings_decision_severity_idx" ON "agent_findings"("decision", "severity");

-- CreateIndex
CREATE UNIQUE INDEX "agent_findings_request_id_ref_key" ON "agent_findings"("request_id", "ref");

-- AddForeignKey
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_cancel_requested_by_id_fkey" FOREIGN KEY ("cancel_requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "agent_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tool_calls" ADD CONSTRAINT "agent_tool_calls_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "agent_tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_findings" ADD CONSTRAINT "agent_findings_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "agent_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_findings" ADD CONSTRAINT "agent_findings_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "agent_tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_findings" ADD CONSTRAINT "agent_findings_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Integrity rules (ADR-0013), enforced by the database ─────────────

-- At most one active Agentic Operations request at a time (cost control).
CREATE UNIQUE INDEX "agent_requests_single_active" ON "agent_requests" ((1))
  WHERE "status" IN ('QUEUED', 'PLANNING', 'RUNNING', 'CONSOLIDATING');

-- A finished request has finished_at; a failed one has an error code.
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_finished_at_chk"
  CHECK ("status" IN ('QUEUED', 'PLANNING', 'RUNNING', 'CONSOLIDATING') OR "finished_at" IS NOT NULL);
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_failed_error_chk"
  CHECK ("status" <> 'FAILED' OR "error_code" IS NOT NULL);
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_limits_chk"
  CHECK ("max_cost_usd" > 0 AND "max_cost_usd" <= 5 AND "max_tasks" BETWEEN 1 AND 6
         AND "max_turns_per_task" BETWEEN 1 AND 100 AND "timeout_ms" > 0);
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_cost_chk" CHECK ("cost_usd" >= 0);
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_plan_source_chk"
  CHECK ("plan_source" IS NULL OR "plan_source" IN ('MODEL', 'DETERMINISTIC'));

ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_cost_chk" CHECK ("cost_usd" >= 0);
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_finished_at_chk"
  CHECK ("status" IN ('PENDING', 'RUNNING') OR "finished_at" IS NOT NULL);

-- A decided recommendation records who decided and when; a pending one does not.
ALTER TABLE "agent_findings" ADD CONSTRAINT "agent_findings_decision_chk"
  CHECK (("decision" = 'PENDING' AND "decided_by_id" IS NULL AND "decided_at" IS NULL)
      OR ("decision" <> 'PENDING' AND "decided_by_id" IS NOT NULL AND "decided_at" IS NOT NULL));

-- The tool trace is append-only.
CREATE TRIGGER "agent_tool_calls_append_only"
  BEFORE UPDATE OR DELETE ON "agent_tool_calls"
  FOR EACH ROW EXECUTE FUNCTION "forbid_mutation"();
