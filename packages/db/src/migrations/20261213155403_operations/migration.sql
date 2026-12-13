CREATE TYPE "approval_role" AS ENUM('homologation', 'cybersecurity');--> statement-breakpoint
CREATE TYPE "geofence_kind" AS ENUM('speed_limit', 'low_emission');--> statement-breakpoint
CREATE TABLE "geofences" (
	"id" uuid PRIMARY KEY,
	"demo_session_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "geofence_kind" NOT NULL,
	"center" text NOT NULL,
	"rings" integer NOT NULL,
	"limit_kph" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ota_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"demo_session_id" uuid NOT NULL,
	"version" text NOT NULL,
	"manifest_sha256" text NOT NULL,
	"role" "approval_role" NOT NULL,
	"approver" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "geofences_session_idx" ON "geofences" ("demo_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ota_approvals_session_manifest_role_unique" ON "ota_approvals" ("demo_session_id","manifest_sha256","role");--> statement-breakpoint
CREATE UNIQUE INDEX "ota_approvals_session_manifest_approver_unique" ON "ota_approvals" ("demo_session_id","manifest_sha256",lower("approver"));