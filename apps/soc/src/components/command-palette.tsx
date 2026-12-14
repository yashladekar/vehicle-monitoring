"use client";

import { useQuery } from "@tanstack/react-query";
import { Car, CornerDownLeft, Search, ShieldAlert } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { useTRPC } from "@/lib/api";

type Result = { id: string; label: string; hint: string; href: string; kind: "page" | "vehicle" | "search" };

export function CommandPalette({
  open,
  onClose,
  pages,
}: {
  open: boolean;
  onClose: () => void;
  pages: readonly { href: string; label: string }[];
}) {
  const trpc = useTRPC();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const vehicles = useQuery(
    trpc.soc.vehicles.queryOptions(undefined, { enabled: open, staleTime: 15_000 }),
  );

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchedPages = pages
      .filter((page) => !q || page.label.toLowerCase().includes(q))
      .map<Result>((page) => ({
        id: `page:${page.href}`,
        label: page.label,
        hint: "Go to",
        href: page.href,
        kind: "page",
      }));
    const matchedVehicles = (vehicles.data ?? [])
      .filter(
        (vehicle) =>
          !q ||
          vehicle.vehicleId.toLowerCase().includes(q) ||
          vehicle.model.toLowerCase().includes(q),
      )
      .slice(0, 6)
      .map<Result>((vehicle) => ({
        id: `vehicle:${vehicle.vehicleId}`,
        label: vehicle.vehicleId,
        hint: `${vehicle.model} · risk ${vehicle.risk}`,
        href: `/vehicles/${vehicle.vehicleId}`,
        kind: "vehicle",
      }));
    const search: Result[] = q
      ? [
          {
            id: "search:alerts",
            label: `Search alerts for “${query.trim()}”`,
            hint: "All cases",
            href: `/alerts?status=all&vehicle=${encodeURIComponent(query.trim())}`,
            kind: "search",
          },
        ]
      : [];
    return [
      { title: "Pages", items: matchedPages },
      { title: "Vehicles", items: matchedVehicles },
      { title: "Alerts", items: search },
    ].filter((group) => group.items.length > 0);
  }, [pages, query, vehicles.data]);

  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const activeIndex = flat.length === 0 ? -1 : Math.min(active, flat.length - 1);

  const go = (result: Result | undefined) => {
    if (!result) return;
    onClose();
    router.push(result.href as Route);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-background/70 px-4 pt-[12vh] backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command menu"
        className="w-full max-w-xl border bg-card shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b px-3">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={input}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((index) => (flat.length === 0 ? 0 : (index + 1) % flat.length));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) => (flat.length === 0 ? 0 : (index - 1 + flat.length) % flat.length));
              } else if (event.key === "Enter") {
                event.preventDefault();
                go(flat[activeIndex]);
              } else if (event.key === "Escape") {
                onClose();
              }
            }}
            placeholder="Search pages, vehicles or alerts…"
            aria-label="Search"
            className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="border px-1.5 py-0.5 text-[10px] text-muted-foreground">esc</kbd>
        </div>
        <div className="max-h-[55vh] overflow-y-auto p-1.5">
          {flat.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              Nothing matches “{query.trim()}”.
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.title}>
                <p className="px-2 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  {group.title}
                </p>
                <ul>
                  {group.items.map((result) => {
                    const index = flat.indexOf(result);
                    const Icon = result.kind === "vehicle" ? Car : result.kind === "search" ? ShieldAlert : Search;
                    return (
                      <li key={result.id}>
                        <button
                          type="button"
                          onMouseEnter={() => setActive(index)}
                          onClick={() => go(result)}
                          className={
                            "flex w-full items-center gap-3 px-2.5 py-2 text-left text-sm outline-none " +
                            (index === activeIndex ? "bg-secondary text-foreground" : "text-muted-foreground")
                          }
                        >
                          <Icon className="size-3.5 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{result.label}</span>
                          <span className="max-w-52 truncate text-[11px] text-muted-foreground">
                            {result.hint}
                          </span>
                          {index === activeIndex && <CornerDownLeft className="size-3 shrink-0" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>
        <div className="flex items-center justify-between border-t px-3 py-2 text-[10px] text-muted-foreground">
          <span>↑↓ to move · ↵ to open</span>
          <span>{flat.length} result{flat.length === 1 ? "" : "s"}</span>
        </div>
      </div>
    </div>
  );
}
