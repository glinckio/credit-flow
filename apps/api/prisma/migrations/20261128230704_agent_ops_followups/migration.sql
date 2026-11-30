-- AlterTable
ALTER TABLE "agent_requests" ADD COLUMN     "parent_finding_id" UUID;

-- CreateTable
CREATE TABLE "agent_finding_recurrences" (
    "id" BIGSERIAL NOT NULL,
    "request_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "finding_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_finding_recurrences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_finding_recurrences_finding_id_idx" ON "agent_finding_recurrences"("finding_id");

-- CreateIndex
CREATE UNIQUE INDEX "agent_finding_recurrences_request_id_finding_id_key" ON "agent_finding_recurrences"("request_id", "finding_id");

-- AddForeignKey
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_parent_finding_id_fkey" FOREIGN KEY ("parent_finding_id") REFERENCES "agent_findings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_finding_recurrences" ADD CONSTRAINT "agent_finding_recurrences_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "agent_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_finding_recurrences" ADD CONSTRAINT "agent_finding_recurrences_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "agent_tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_finding_recurrences" ADD CONSTRAINT "agent_finding_recurrences_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "agent_findings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Follow-ups are looked up by their parent finding.
CREATE INDEX "agent_requests_parent_finding_id_idx" ON "agent_requests"("parent_finding_id");

-- Recurrences are facts about past runs: append-only (ADR-0013, Phase 4).
CREATE TRIGGER "agent_finding_recurrences_append_only"
  BEFORE UPDATE OR DELETE ON "agent_finding_recurrences"
  FOR EACH ROW EXECUTE FUNCTION "forbid_mutation"();
