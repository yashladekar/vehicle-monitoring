CREATE TABLE "live_telemetry" (
	"demo_session_id" uuid,
	"vehicle_id" text,
	"sample" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_telemetry_pkey" PRIMARY KEY("demo_session_id","vehicle_id")
);
--> statement-breakpoint
ALTER TABLE "live_telemetry" ADD CONSTRAINT "live_telemetry_vehicle_id_vehicles_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id");