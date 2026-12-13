import type { Metadata } from "next";

import { VehicleList } from "@/components/vehicles";

export const metadata: Metadata = { title: "Vehicles" };

export default function VehiclesPage() {
  return <VehicleList />;
}
