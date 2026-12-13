import type { Metadata } from "next";

import { ThreatMatrix } from "@/components/threat-matrix";

export const metadata: Metadata = { title: "Threat matrix" };

export default function MatrixPage() {
  return <ThreatMatrix />;
}
