import type { Metadata } from "next";
import { Suspense } from "react";

import { AlertQueue } from "@/components/alert-queue";
import { Loading } from "@/components/parts";

export const metadata: Metadata = { title: "Alerts" };

export default function AlertsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <AlertQueue />
    </Suspense>
  );
}
