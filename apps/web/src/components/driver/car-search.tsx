"use client";

import { Input } from "@vehicle-monitoring/ui/components/input";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { getHeroVehicle, HERO_FLEET, type HeroVehicle } from "@vehicle-monitoring/voc-core";
import { Search } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";

import { useSim } from "@/simulation/store";

const LIMIT = 8;

type Match = HeroVehicle & { faults: number; quarantined: boolean };

/**
 * Test aid: points the companion at any car in the full-physics fleet.
 * Matches ID, VIN, model or powertrain; with no query, cars with faults come first.
 */
export function CarSearch({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const live = useSim((s) => s.snapshot?.vehicles);

  const matches = useMemo<Match[]>(() => {
    const byId = new Map((live ?? []).map((v) => [v.id, v]));
    const q = query.trim().toLowerCase();
    const all = HERO_FLEET.map((v) => ({
      ...v,
      faults: byId.get(v.id)?.dtcs.length ?? 0,
      quarantined: byId.get(v.id)?.quarantined ?? false,
    }));
    if (!q) return all.sort((a, b) => b.faults - a.faults).slice(0, LIMIT);
    return all
      .filter((v) =>
        [v.id, v.vin, v.model, v.powertrain].some((field) => field.toLowerCase().includes(q)),
      )
      .slice(0, LIMIT);
  }, [live, query]);

  const current = getHeroVehicle(value);

  const pick = (id: string) => {
    onChange(id);
    setQuery("");
    setOpen(false);
    input.current?.blur();
  };

  return (
    <div className={cn("relative", className)}>
      <label className="flex items-center gap-2 rounded-xl border bg-background px-3 focus-within:ring-1 focus-within:ring-ring/50">
        <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="sr-only">Find a car to view</span>
        <Input
          ref={input}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && matches[active] ? `${listId}-${active}` : undefined}
          placeholder={current ? `${current.id}, ${current.model}. Search ID, VIN or model` : "Search ID, VIN or model"}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setOpen(true);
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive((i) => (i + step + matches.length) % Math.max(matches.length, 1));
            } else if (e.key === "Enter" && matches[active]) {
              e.preventDefault();
              pick(matches[active].id);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          className="h-10 border-0 bg-transparent px-0 text-sm focus-visible:ring-0 md:text-sm dark:bg-transparent"
        />
        <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
          Test
        </span>
      </label>

      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Cars"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-80 overflow-y-auto rounded-xl border bg-popover p-1 text-sm shadow-lg max-lg:inset-x-2"
        >
          {matches.length === 0 && (
            <li className="px-3 py-2 text-muted-foreground">No car matches “{query}”.</li>
          )}
          {!query && matches.length > 0 && (
            <li aria-hidden className="px-3 pt-1.5 pb-1 text-xs text-muted-foreground">
              Cars with faults first
            </li>
          )}
          {matches.map((v, i) => (
            <li
              key={v.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown, so the pick lands before the input's blur closes the list
              onMouseDown={(e) => {
                e.preventDefault();
                pick(v.id);
              }}
              onMouseMove={() => setActive(i)}
              className={cn(
                "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2",
                i === active && "bg-muted",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block font-medium">
                  {v.id}
                  {v.id === value && <span className="ml-2 text-xs text-muted-foreground">Viewing</span>}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {v.model}, {v.powertrain === "EV" ? "electric" : "combustion"} ·{" "}
                  <span className="font-mono">{v.vin}</span>
                </span>
              </span>
              {v.quarantined ? (
                <span className="shrink-0 text-xs font-medium text-critical">Quarantined</span>
              ) : v.faults > 0 ? (
                <span className="shrink-0 text-xs font-medium text-warning">
                  {v.faults} {v.faults === 1 ? "fault" : "faults"}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
