"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { toast } from "sonner";

/** Something the server shows once and cannot show again. */
export function Secret({ label, value }: { label: string; value: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error("The browser blocked copying");
    }
  };
  return (
    <div role="status" className="flex items-center gap-3 border bg-muted p-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{label}. Copy it now, it is not shown again.</p>
        <p className="font-mono text-xs break-all">{value}</p>
      </div>
      <Button variant="outline" onClick={() => void copy()}>
        Copy
      </Button>
    </div>
  );
}
