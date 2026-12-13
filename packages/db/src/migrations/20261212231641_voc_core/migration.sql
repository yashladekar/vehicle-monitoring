CREATE TYPE "hazard_kind" AS ENUM('pothole', 'black_ice', 'debris');--> statement-breakpoint
CREATE TYPE "incident_status" AS ENUM('open', 'scheduled', 'resolved');--> statement-breakpoint
CREATE TYPE "garage_order_status" AS ENUM('booked', 'completed', 'cancelled');--> statement-breakpoint
CREATE TYPE "powertrain" AS ENUM('ICE', 'EV');--> statement-breakpoint
CREATE TYPE "ota_stage" AS ENUM('blocked', 'canary', 'promoted', 'rolled_back');--> statement-breakpoint
CREATE TYPE "incident_severity" AS ENUM('warning', 'critical');--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL UNIQUE,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "garage_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"demo_session_id" uuid NOT NULL,
	"vehicle_id" text NOT NULL,
	"incident_id" uuid,
	"dtc" text NOT NULL,
	"vin" text NOT NULL,
	"sku" text NOT NULL,
	"part_name" text NOT NULL,
	"garage_id" text NOT NULL,
	"slot" timestamp with time zone NOT NULL,
	"quote_usd" integer NOT NULL,
	"status" "garage_order_status" DEFAULT 'booked'::"garage_order_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "hazard_zones" (
	"id" uuid PRIMARY KEY,
	"demo_session_id" uuid NOT NULL,
	"kind" "hazard_kind" NOT NULL,
	"cell" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"reported_by" text NOT NULL,
	"confirmations" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "health_passports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"demo_session_id" uuid NOT NULL,
	"vehicle_id" text NOT NULL,
	"vin" text NOT NULL,
	"score" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incidents" (
	"id" uuid PRIMARY KEY,
	"demo_session_id" uuid NOT NULL,
	"vehicle_id" text NOT NULL,
	"dtc" text NOT NULL,
	"severity" "incident_severity" NOT NULL,
	"status" "incident_status" DEFAULT 'open'::"incident_status" NOT NULL,
	"cell" text NOT NULL,
	"district" text NOT NULL,
	"speed_kph" real NOT NULL,
	"bus_load_pct" real NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ota_rollouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"demo_session_id" uuid NOT NULL,
	"vehicle_id" text NOT NULL,
	"incident_id" uuid,
	"district" text NOT NULL,
	"from_version" text NOT NULL,
	"to_version" text NOT NULL,
	"stage" "ota_stage" NOT NULL,
	"percent" integer NOT NULL,
	"zone_fleet" integer NOT NULL,
	"nrc" text,
	"reason" text,
	"gear" text NOT NULL,
	"speed_kph" real NOT NULL,
	"canary_health" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "vehicles" (
	"id" text PRIMARY KEY,
	"vin" text NOT NULL UNIQUE,
	"model" text NOT NULL,
	"model_code" text NOT NULL,
	"powertrain" "powertrain" NOT NULL,
	"factory_firmware" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" ("user_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" ("identifier");--> statement-breakpoint
CREATE INDEX "garage_orders_session_vehicle_idx" ON "garage_orders" ("demo_session_id","vehicle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "garage_orders_slot_unique" ON "garage_orders" ("demo_session_id","garage_id","slot") WHERE "status" = 'booked';--> statement-breakpoint
CREATE UNIQUE INDEX "garage_orders_open_fault_unique" ON "garage_orders" ("demo_session_id","vehicle_id","dtc") WHERE "status" = 'booked';--> statement-breakpoint
CREATE UNIQUE INDEX "hazard_zones_session_cell_kind_unique" ON "hazard_zones" ("demo_session_id","cell","kind");--> statement-breakpoint
CREATE INDEX "health_passports_session_vehicle_idx" ON "health_passports" ("demo_session_id","vehicle_id");--> statement-breakpoint
CREATE INDEX "incidents_session_created_idx" ON "incidents" ("demo_session_id","created_at");--> statement-breakpoint
CREATE INDEX "incidents_session_vehicle_idx" ON "incidents" ("demo_session_id","vehicle_id");--> statement-breakpoint
CREATE INDEX "ota_rollouts_session_created_idx" ON "ota_rollouts" ("demo_session_id","created_at");--> statement-breakpoint
CREATE INDEX "ota_rollouts_session_vehicle_idx" ON "ota_rollouts" ("demo_session_id","vehicle_id");--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "garage_orders" ADD CONSTRAINT "garage_orders_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id");--> statement-breakpoint
ALTER TABLE "garage_orders" ADD CONSTRAINT "garage_orders_incident_id_incidents_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incidents"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hazard_zones" ADD CONSTRAINT "hazard_zones_reported_by_vehicles_id_fkey" FOREIGN KEY ("reported_by") REFERENCES "vehicles"("id");--> statement-breakpoint
ALTER TABLE "health_passports" ADD CONSTRAINT "health_passports_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id");--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id");--> statement-breakpoint
ALTER TABLE "ota_rollouts" ADD CONSTRAINT "ota_rollouts_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id");--> statement-breakpoint
ALTER TABLE "ota_rollouts" ADD CONSTRAINT "ota_rollouts_incident_id_incidents_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incidents"("id") ON DELETE SET NULL;