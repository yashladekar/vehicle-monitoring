CREATE TYPE "attack_kind" AS ENUM('flood', 'fuzz', 'replay');--> statement-breakpoint
CREATE TYPE "soc_case_status" AS ENUM('new', 'investigating', 'resolved');--> statement-breakpoint
CREATE TYPE "soc_resolution" AS ENUM('true_positive', 'exercise', 'false_positive');--> statement-breakpoint
CREATE TYPE "soc_action_type" AS ENUM('isolate', 'evict_node');--> statement-breakpoint
CREATE TYPE "soc_action_status" AS ENUM('pending', 'done', 'expired');--> statement-breakpoint
CREATE TYPE "soc_role" AS ENUM('viewer', 'analyst', 'lead', 'admin');--> statement-breakpoint
CREATE TYPE "soc_severity" AS ENUM('critical', 'high', 'medium');--> statement-breakpoint
CREATE TYPE "soc_vehicle_state" AS ENUM('open', 'contained', 'closed');--> statement-breakpoint
CREATE TABLE "soc_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"alert_id" uuid NOT NULL,
	"type" "soc_action_type" NOT NULL,
	"status" "soc_action_status" DEFAULT 'pending'::"soc_action_status" NOT NULL,
	"reason" text NOT NULL,
	"requested_by" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "soc_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"demo_session_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"vehicle_id" text NOT NULL,
	"kind" "attack_kind" NOT NULL,
	"severity" "soc_severity" NOT NULL,
	"vehicle_state" "soc_vehicle_state" NOT NULL,
	"case_status" "soc_case_status" DEFAULT 'new'::"soc_case_status" NOT NULL,
	"resolution" "soc_resolution",
	"assignee_id" text,
	"findings" jsonb NOT NULL,
	"context" jsonb NOT NULL,
	"detected_in_s" real,
	"contained_in_s" real,
	"blocked_frames" integer DEFAULT 0 NOT NULL,
	"playbook_done" text[] DEFAULT '{}'::text[] NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "soc_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"alert_id" uuid,
	"actor_id" text,
	"actor_name" text,
	"type" text NOT NULL,
	"detail" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "soc_members" (
	"user_id" text PRIMARY KEY,
	"role" "soc_role" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "soc_actions_alert_idx" ON "soc_actions" ("alert_id");--> statement-breakpoint
CREATE UNIQUE INDEX "soc_actions_pending_unique" ON "soc_actions" ("alert_id") WHERE "status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "soc_alerts_source_unique" ON "soc_alerts" ("demo_session_id","source_id");--> statement-breakpoint
CREATE INDEX "soc_alerts_detected_idx" ON "soc_alerts" ("detected_at");--> statement-breakpoint
CREATE INDEX "soc_alerts_vehicle_idx" ON "soc_alerts" ("vehicle_id","detected_at");--> statement-breakpoint
CREATE INDEX "soc_events_alert_idx" ON "soc_events" ("alert_id","created_at");--> statement-breakpoint
CREATE INDEX "soc_events_created_idx" ON "soc_events" ("created_at");--> statement-breakpoint
ALTER TABLE "soc_actions" ADD CONSTRAINT "soc_actions_alert_id_soc_alerts_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "soc_alerts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "soc_actions" ADD CONSTRAINT "soc_actions_requested_by_user_id_fkey" FOREIGN KEY ("requested_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "soc_alerts" ADD CONSTRAINT "soc_alerts_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id");--> statement-breakpoint
ALTER TABLE "soc_alerts" ADD CONSTRAINT "soc_alerts_assignee_id_user_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "soc_events" ADD CONSTRAINT "soc_events_alert_id_soc_alerts_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "soc_alerts"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "soc_events" ADD CONSTRAINT "soc_events_actor_id_user_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "soc_members" ADD CONSTRAINT "soc_members_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;