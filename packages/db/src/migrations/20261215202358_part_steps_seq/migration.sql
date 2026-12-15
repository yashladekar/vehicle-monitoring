ALTER TABLE "part_request_steps" ADD COLUMN "seq" bigserial;--> statement-breakpoint
DROP INDEX "part_request_steps_request_idx";--> statement-breakpoint
CREATE INDEX "part_request_steps_request_idx" ON "part_request_steps" ("part_request_id","seq");