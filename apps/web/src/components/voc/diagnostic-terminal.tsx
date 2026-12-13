"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { Input } from "@vehicle-monitoring/ui/components/input";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import {
  describeUds,
  formatBytes,
  formatUds,
  keyForSeed,
  parseUds,
  type Powertrain,
} from "@vehicle-monitoring/voc-core";
import { useState } from "react";

import type { VehicleDetail } from "@/simulation/protocol";
import { simulation } from "@/simulation/store";

const PRESETS: { label: string; request: string; evOnly?: boolean }[] = [
  { label: "Read faults", request: "19 02 FF" },
  { label: "Read VIN", request: "22 F1 90" },
  { label: "Software version", request: "22 F1 89" },
  { label: "Charge", request: "22 20 10", evOnly: true },
  { label: "Odometer", request: "22 20 13" },
  { label: "Clear faults", request: "14 FF FF FF" },
  { label: "Extended session", request: "10 03" },
  { label: "Request seed", request: "27 01" },
  { label: "Restart gateway", request: "11 01" },
];

/** Sends ISO 14229 requests to the simulated gateway, which keeps its own session state. */
export function DiagnosticTerminal({
  detail,
  powertrain,
  online,
}: {
  detail: VehicleDetail;
  powertrain: Powertrain;
  online: boolean;
}) {
  const [text, setText] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [recall, setRecall] = useState(-1);
  const [invalid, setInvalid] = useState(false);

  const send = (input: string) => {
    const bytes = parseUds(input);
    if (!bytes) {
      setInvalid(true);
      return;
    }
    simulation.send({ type: "uds", vehicleId: detail.id, bytes });
    const sent = formatBytes(bytes);
    setHistory((h) => [sent, ...h.filter((x) => x !== sent)].slice(0, 20));
    setRecall(-1);
    setText("");
    setInvalid(false);
  };

  // A seed is answered by the very next key, so the helper only shows while one is outstanding.
  const last = detail.uds.at(-1)?.bytes;
  const seed = last?.[0] === 0x67 && last[1] === 0x01 ? last.slice(2) : null;
  const key = seed?.some((b) => b !== 0) ? formatBytes([0x27, 0x02, ...keyForSeed(seed)]) : null;

  return (
    <div className="space-y-3">
      <form
        className="space-y-1"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <div className="flex gap-1.5">
          <Input
            aria-label="UDS request in hex"
            aria-invalid={invalid}
            aria-describedby="uds-hint"
            placeholder="22 F1 90"
            value={text}
            autoComplete="off"
            spellCheck={false}
            disabled={!online}
            className="font-mono"
            onChange={(e) => {
              setText(e.target.value);
              setInvalid(false);
            }}
            onKeyDown={(e) => {
              const step = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
              if (step === 0) return;
              e.preventDefault();
              const next = Math.max(-1, Math.min(history.length - 1, recall + step));
              setRecall(next);
              setText(history[next] ?? "");
            }}
          />
          <Button type="submit" disabled={!online || text.trim() === ""}>
            Send
          </Button>
        </div>
        <p
          id="uds-hint"
          className={cn("text-[11px]", invalid ? "text-critical" : "text-muted-foreground")}
        >
          {!online
            ? "No cloud link. Diagnostics resume when the car is back online."
            : invalid
              ? "Enter whole bytes in hex, up to 32, such as 22 F1 90."
              : "Hex bytes. Press the up arrow for earlier requests."}
        </p>
      </form>

      <div className="flex flex-wrap gap-1.5">
        {PRESETS.filter((p) => !p.evOnly || powertrain === "EV").map((p) => (
          <Button
            key={p.request}
            variant="outline"
            size="xs"
            title={p.request}
            disabled={!online}
            onClick={() => send(p.request)}
          >
            {p.label}
          </Button>
        ))}
        {key && (
          <Button size="xs" title={key} disabled={!online} onClick={() => send(key)}>
            Answer seed with key
          </Button>
        )}
      </div>

      {detail.uds.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No diagnostic traffic yet. Requests, faults and updates appear here.
        </p>
      ) : (
        <ol className="space-y-2 text-[11px]" aria-label="Diagnostic log, newest first">
          {[...detail.uds].reverse().map((m, i) => (
            <li key={detail.uds.length - i} className={cn(m.bytes[0] === 0x7f && "text-critical")}>
              <span className="font-mono break-all">
                {m.dir === "req" ? "Tester" : "ECU"} {formatUds(m)}
              </span>
              <span className={cn("block", m.bytes[0] !== 0x7f && "text-muted-foreground")}>
                {describeUds(m)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
