-- CreateEnum
CREATE TYPE "ImplementationRunStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'CHECKS_FAILED', 'NO_CHANGES', 'FAILED');

-- AlterEnum
ALTER TYPE "AgentRequestPurpose" ADD VALUE 'IMPLEMENTATION';

-- CreateTable
CREATE TABLE "agent_implementation_runs" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "status" "ImplementationRunStatus" NOT NULL DEFAULT 'QUEUED',
    "branch" TEXT,
    "base_commit" TEXT,
    "commit_sha" TEXT,
    "files_changed" INTEGER NOT NULL DEFAULT 0,
    "insertions" INTEGER NOT NULL DEFAULT 0,
    "deletions" INTEGER NOT NULL DEFAULT 0,
    "diff_stat" TEXT,
    "patch" TEXT,
    "checks" JSONB,
    "error_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "agent_implementation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_implementation_runs_request_id_key" ON "agent_implementation_runs"("request_id");

-- CreateIndex
CREATE INDEX "agent_implementation_runs_proposal_id_idx" ON "agent_implementation_runs"("proposal_id");

-- AddForeignKey
ALTER TABLE "agent_implementation_runs" ADD CONSTRAINT "agent_implementation_runs_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "agent_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_implementation_runs" ADD CONSTRAINT "agent_implementation_runs_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "agent_implementation_proposals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Integrity rules (ADR-0013, Phase 6) ─────────────

-- One implementation in progress per proposal.
CREATE UNIQUE INDEX "agent_implementation_runs_single_active" ON "agent_implementation_runs" ("proposal_id")
  WHERE "status" IN ('QUEUED', 'RUNNING');

-- Finished runs have finished_at; a committed outcome has its branch and commit; a failure has a code.
ALTER TABLE "agent_implementation_runs" ADD CONSTRAINT "agent_implementation_runs_finished_chk"
  CHECK ("status" IN ('QUEUED', 'RUNNING') OR "finished_at" IS NOT NULL);
ALTER TABLE "agent_implementation_runs" ADD CONSTRAINT "agent_implementation_runs_commit_chk"
  CHECK ("status" NOT IN ('SUCCEEDED', 'CHECKS_FAILED') OR ("branch" IS NOT NULL AND "commit_sha" IS NOT NULL));
ALTER TABLE "agent_implementation_runs" ADD CONSTRAINT "agent_implementation_runs_failed_chk"
  CHECK ("status" <> 'FAILED' OR "error_code" IS NOT NULL);
