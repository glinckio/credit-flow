-- At most one active builder run at a time (QUEUED or RUNNING).
CREATE UNIQUE INDEX "builder_runs_single_active" ON "builder_runs" ((1)) WHERE "status" IN ('QUEUED', 'RUNNING');

-- A finished run has finished_at; a failed one has an error code.
ALTER TABLE "builder_runs" ADD CONSTRAINT "builder_runs_finished_at_chk"
  CHECK ("status" IN ('QUEUED', 'RUNNING') OR "finished_at" IS NOT NULL);
ALTER TABLE "builder_runs" ADD CONSTRAINT "builder_runs_failed_error_chk"
  CHECK ("status" <> 'FAILED' OR "error_code" IS NOT NULL);
