"use client";

import { ATTACKS } from "@vehicle-monitoring/voc-core/ids";
import { ATTACK_KINDS } from "@vehicle-monitoring/voc-core/soc";

import type { Outputs } from "@/lib/api";

import { ATTACK_COLOR, StackedAreaChart } from "./charts";

export function AlertChart({
  from,
  bucketHours,
  bars,
  series,
  zoomable,
  onRangeSelect,
}: {
  from: string;
  bucketHours: 1 | 6 | 24;
  bars: number;
  series: Outputs["overview"]["series"];
  zoomable?: boolean;
  onRangeSelect?: (start: number, end: number) => void;
}) {
  const data = Array.from({ length: bars }, (_, i) => {
    const at = new Date(from);
    if (bucketHours === 1) at.setHours(at.getHours() + i);
    else if (bucketHours === 6) at.setHours(at.getHours() + i * 6);
    else at.setDate(at.getDate() + i);
    const values = ATTACK_KINDS.map(
      (kind) => series.find((s) => s.bucket === i && s.kind === kind)?.total ?? 0,
    );
    const hour = `${String(at.getHours()).padStart(2, "0")}:00`;
    const label =
      bucketHours === 24
        ? at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })
        : bucketHours === 6
          ? `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${hour}`
          : hour;
    return { label, values, total: values.reduce((sum, value) => sum + value, 0) };
  });

  return (
    <StackedAreaChart
      data={data}
      series={ATTACK_KINDS.map((kind) => ({
        label: ATTACKS[kind].label,
        color: ATTACK_COLOR[kind],
      }))}
      caption={`Alerts per ${bucketHours === 1 ? "hour" : bucketHours === 6 ? "6 hours" : "day"}${zoomable ? " · drag to zoom" : ""}`}
      onRangeSelect={zoomable ? onRangeSelect : undefined}
    />
  );
}
