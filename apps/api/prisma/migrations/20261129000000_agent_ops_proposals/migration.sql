-- CreateEnum
CREATE TYPE "AgentRequestPurpose" AS ENUM ('ANALYSIS', 'FOLLOW_UP', 'PROPOSAL');

-- CreateEnum
CREATE TYPE "ImplementationProposalStatus" AS ENUM ('PROPOSED', 'AUTHORIZED', 'DECLINED');


-- AlterTable
ALTER TABLE "agent_requests" ADD COLUMN     "purpose" "AgentRequestPurpose" NOT NULL DEFAULT 'ANALYSIS';

-- CreateTable
CREATE TABLE "agent_implementation_proposals" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "finding_id" UUID NOT NULL,
    "summary" TEXT NOT NULL,
    "plan" JSONB NOT NULL,
    "status" "ImplementationProposalStatus" NOT NULL DEFAULT 'PROPOSED',
    "decision_note" VARCHAR(500),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_implementation_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_implementation_proposals_request_id_key" ON "agent_implementation_proposals"("request_id");

-- CreateIndex
CREATE INDEX "agent_implementation_proposals_finding_id_idx" ON "agent_implementation_proposals"("finding_id");

-- CreateIndex
CREATE INDEX "agent_implementation_proposals_status_idx" ON "agent_implementation_proposals"("status");

-- AddForeignKey
ALTER TABLE "agent_implementation_proposals" ADD CONSTRAINT "agent_implementation_proposals_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "agent_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_implementation_proposals" ADD CONSTRAINT "agent_implementation_proposals_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "agent_tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_implementation_proposals" ADD CONSTRAINT "agent_implementation_proposals_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "agent_findings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_implementation_proposals" ADD CONSTRAINT "agent_implementation_proposals_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Integrity rules (ADR-0013, Phase 5) ─────────────

-- Existing follow-ups ("Investigar mais", Phase 4) get their purpose.
UPDATE "agent_requests" SET "purpose" = 'FOLLOW_UP' WHERE "parent_finding_id" IS NOT NULL;

-- Follow-ups and proposals always point at a finding; plain analyses never do.
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_purpose_parent_chk"
  CHECK (("purpose" = 'ANALYSIS') = ("parent_finding_id" IS NULL));

-- A decided proposal records who decided and when; a pending one does not.
ALTER TABLE "agent_implementation_proposals" ADD CONSTRAINT "agent_implementation_proposals_decision_chk"
  CHECK (("status" = 'PROPOSED' AND "decided_by_id" IS NULL AND "decided_at" IS NULL)
      OR ("status" <> 'PROPOSED' AND "decided_by_id" IS NOT NULL AND "decided_at" IS NOT NULL));
