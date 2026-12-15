CREATE TYPE "part_request_state" AS ENUM('awaiting_approval', 'declined', 'expired', 'on_order', 'in_transit', 'reserved', 'booked', 'completed', 'cancelled');--> statement-breakpoint
CREATE TYPE "part_source" AS ENUM('garage', 'warehouse', 'manufacturing');--> statement-breakpoint
CREATE TYPE "manufacturing_ticket_status" AS ENUM('open', 'fulfilled', 'cancelled');--> statement-breakpoint
CREATE TABLE "manufacturing_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"demo_session_id" uuid NOT NULL,
	"part_request_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"vin" text NOT NULL,
	"sku" text NOT NULL,
	"part_name" text NOT NULL,
	"garage_id" text NOT NULL,
	"status" "manufacturing_ticket_status" DEFAULT 'open'::"manufacturing_ticket_status" NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fulfilled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "part_request_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"demo_session_id" uuid NOT NULL,
	"part_request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"note" text NOT NULL,
	"actor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "part_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"demo_session_id" uuid NOT NULL,
	"vehicle_id" text NOT NULL,
	"incident_id" uuid,
	"dtc" text NOT NULL,
	"vin" text NOT NULL,
	"sku" text NOT NULL,
	"part_name" text NOT NULL,
	"state" "part_request_state" DEFAULT 'awaiting_approval'::"part_request_state" NOT NULL,
	"source" "part_source",
	"garage_id" text,
	"garage_order_id" uuid,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "garage_orders" ADD COLUMN "from_stock" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "manufacturing_tickets_session_created_idx" ON "manufacturing_tickets" ("demo_session_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "manufacturing_tickets_request_unique" ON "manufacturing_tickets" ("part_request_id");--> statement-breakpoint
CREATE INDEX "part_request_steps_request_idx" ON "part_request_steps" ("part_request_id","created_at");--> statement-breakpoint
CREATE INDEX "part_requests_session_created_idx" ON "part_requests" ("demo_session_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "part_requests_open_fault_unique" ON "part_requests" ("demo_session_id","vehicle_id","dtc") WHERE "state" in ('awaiting_approval', 'on_order', 'in_transit', 'reserved', 'booked');--> statement-breakpoint
ALTER TABLE "manufacturing_tickets" ADD CONSTRAINT "manufacturing_tickets_part_request_id_part_requests_id_fkey" FOREIGN KEY ("part_request_id") REFERENCES "part_requests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "part_request_steps" ADD CONSTRAINT "part_request_steps_part_request_id_part_requests_id_fkey" FOREIGN KEY ("part_request_id") REFERENCES "part_requests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "part_requests" ADD CONSTRAINT "part_requests_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id");--> statement-breakpoint
ALTER TABLE "part_requests" ADD CONSTRAINT "part_requests_incident_id_incidents_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incidents"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "part_requests" ADD CONSTRAINT "part_requests_garage_order_id_garage_orders_id_fkey" FOREIGN KEY ("garage_order_id") REFERENCES "garage_orders"("id") ON DELETE SET NULL;