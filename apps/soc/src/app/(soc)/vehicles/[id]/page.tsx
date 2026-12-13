import type { Metadata } from "next";

import { VehicleDetail } from "@/components/vehicles";

export const metadata: Metadata = { title: "Vehicle" };

export default async function VehiclePage({ params }: { params: Promise<{ id: string }> }) {
  return <VehicleDetail vehicleId={(await params).id} />;
}
