-- CreateEnum
CREATE TYPE "BuilderRunStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "BuilderTrigger" AS ENUM ('WEB', 'CLI');

-- CreateEnum
CREATE TYPE "InsightCategory" AS ENUM ('FEATURE', 'UX', 'QUALITY', 'PERFORMANCE', 'SECURITY', 'OBSERVABILITY', 'ACCESSIBILITY', 'DOCUMENTATION');

-- CreateEnum
CREATE TYPE "InsightPriority" AS ENUM ('HIGH', 'MEDIUM', 'LOW');

-- CreateEnum
CREATE TYPE "InsightStatus" AS ENUM ('NEW', 'ACCEPTED', 'DISMISSED');

-- CreateTable
CREATE TABLE "builder_runs" (
    "id" UUID NOT NULL,
    "trigger" "BuilderTrigger" NOT NULL,
    "requested_by_id" UUID,
    "status" "BuilderRunStatus" NOT NULL DEFAULT 'QUEUED',
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DECIMAL(12,6),
    "error_code" TEXT,
    "summary" TEXT,
    "queued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "builder_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "builder_insights" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "category" "InsightCategory" NOT NULL,
    "priority" "InsightPriority" NOT NULL,
    "area" VARCHAR(80) NOT NULL,
    "description" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "suggestion" TEXT NOT NULL,
    "files" TEXT[],
    "status" "InsightStatus" NOT NULL DEFAULT 'NEW',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "builder_insights_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "builder_runs_queued_at_idx" ON "builder_runs"("queued_at");

-- CreateIndex
CREATE INDEX "builder_insights_run_id_idx" ON "builder_insights"("run_id");

-- CreateIndex
CREATE INDEX "builder_insights_status_priority_idx" ON "builder_insights"("status", "priority");

-- AddForeignKey
ALTER TABLE "builder_runs" ADD CONSTRAINT "builder_runs_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "builder_insights" ADD CONSTRAINT "builder_insights_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "builder_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "builder_insights" ADD CONSTRAINT "builder_insights_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
