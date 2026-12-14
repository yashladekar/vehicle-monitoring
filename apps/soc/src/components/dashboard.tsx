"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  GripVertical,
  LayoutDashboard,
  RotateCcw,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export type Span = 1 | 2 | 3;

export type PanelDef = {
  id: string;
  title: string;
  aside?: React.ReactNode;
  span?: Span;
  className?: string;
  content: React.ReactNode | ((editing: boolean) => React.ReactNode);
};

type Stored = { order: string[]; spans: Record<string, Span> };

const SPANS: Record<Span, string> = {
  1: "col-span-1",
  2: "col-span-1 md:col-span-2 xl:col-span-2",
  3: "col-span-1 md:col-span-2 xl:col-span-3",
};

const storageKeyFor = (key: string) => `soc-dashboard:${key}`;

const isSpan = (value: unknown): value is Span => value === 1 || value === 2 || value === 3;

export function Dashboard({
  storageKey,
  panels,
  toolbar,
}: {
  storageKey: string;
  panels: PanelDef[];
  toolbar?: React.ReactNode;
}) {
  const defaults = useRef<Stored>({
    order: panels.map((panel) => panel.id),
    spans: Object.fromEntries(
      panels.map((panel) => [panel.id, panel.span ?? 1]),
    ) as Record<string, Span>,
  });
  const [state, setState] = useState<Stored>(() => ({
    order: [...defaults.current.order],
    spans: { ...defaults.current.spans },
  }));
  const [editing, setEditing] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKeyFor(storageKey));
      const saved = raw ? (JSON.parse(raw) as Partial<Stored>) : null;
      if (saved && Array.isArray(saved.order)) {
        const known = new Set(defaults.current.order);
        const order = [
          ...saved.order.filter((id): id is string => typeof id === "string" && known.has(id)),
          ...defaults.current.order.filter((id) => !saved.order!.includes(id)),
        ];
        const spans = { ...defaults.current.spans };
        for (const id of order) {
          const span = saved.spans?.[id];
          if (isSpan(span)) spans[id] = span;
        }
        setState({ order, spans });
      }
    } catch {
      // A corrupt layout falls back to the defaults.
    }
    setMounted(true);
  }, [storageKey]);

  useEffect(() => {
    if (!mounted) return;
    try {
      localStorage.setItem(storageKeyFor(storageKey), JSON.stringify(state));
    } catch {
      // Storage can be blocked; the layout still works for this visit.
    }
  }, [mounted, storageKey, state]);

  const byId = useMemo(() => new Map(panels.map((panel) => [panel.id, panel])), [panels]);
  const ordered = useMemo(() => {
    const list = state.order
      .map((id) => byId.get(id))
      .filter((panel): panel is PanelDef => !!panel);
    for (const panel of panels)
      if (!state.order.includes(panel.id)) list.push(panel);
    return list;
  }, [state.order, byId, panels]);

  const setSpan = (id: string, span: Span) =>
    setState((current) => ({ ...current, spans: { ...current.spans, [id]: span } }));

  const moveBefore = (source: string, target: string) => {
    if (source === target) return;
    setState((current) => {
      const order = current.order.filter((id) => id !== source);
      const at = order.indexOf(target);
      order.splice(at < 0 ? order.length : at, 0, source);
      return { ...current, order };
    });
  };

  const nudge = (id: string, delta: number) =>
    setState((current) => {
      const order = [...current.order];
      const from = order.indexOf(id);
      const to = from + delta;
      if (from < 0 || to < 0 || to >= order.length) return current;
      [order[from], order[to]] = [order[to]!, order[from]!];
      return { ...current, order };
    });

  const reset = () =>
    setState({ order: [...defaults.current.order], spans: { ...defaults.current.spans } });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {toolbar}
          <p className="text-xs text-muted-foreground">
            {editing
              ? "Drag a panel by its handle, or use the arrows. Widths and order are saved in this browser."
              : ""}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {editing && (
            <Button variant="ghost" size="sm" onClick={reset}>
              <RotateCcw />
              Reset layout
            </Button>
          )}
          <Button
            variant={editing ? "default" : "outline"}
            size="sm"
            onClick={() => setEditing((current) => !current)}
            aria-pressed={editing}
          >
            {editing ? <Check /> : <LayoutDashboard />}
            {editing ? "Done" : "Customize"}
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {ordered.map((panel, index) => {
          const span = state.spans[panel.id] ?? panel.span ?? 1;
          return (
            <section
              key={panel.id}
              onDragOver={(event) => {
                if (!editing) return;
                event.preventDefault();
                if (dragId && dragId !== panel.id) setOverId(panel.id);
              }}
              onDragLeave={() => setOverId(null)}
              onDrop={(event) => {
                if (!editing) return;
                event.preventDefault();
                const source = dragId ?? event.dataTransfer.getData("text/plain");
                if (source) moveBefore(source, panel.id);
                setDragId(null);
                setOverId(null);
              }}
              className={cn(
                "min-w-0 border bg-card",
                SPANS[span],
                editing && "ring-1 ring-transparent transition-shadow",
                overId === panel.id && "ring-2 ring-ring/60",
                dragId === panel.id && "opacity-50",
                panel.className,
              )}
            >
              <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3.5 pb-2.5">
                {editing && (
                  <span
                    draggable
                    aria-label={`Drag ${panel.title}`}
                    onDragStart={(event) => {
                      setDragId(panel.id);
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", panel.id);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setOverId(null);
                    }}
                    className="shrink-0 cursor-grab text-muted-foreground"
                  >
                    <GripVertical className="size-4" />
                  </span>
                )}
                <h2 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  {panel.title}
                </h2>
                {panel.aside && (
                  <div className="ml-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {panel.aside}
                  </div>
                )}
                {editing && (
                  <div className={cn("flex flex-wrap items-center gap-1", !panel.aside && "ml-auto")}>
                    <span className="mr-1 text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      Width
                    </span>
                    {([1, 2, 3] as Span[]).map((option) => (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={span === option}
                        onClick={() => setSpan(panel.id, option)}
                        className="h-6 min-w-7 border px-1 text-[10px] text-muted-foreground hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                      >
                        {option === 3 ? "Full" : `${option}/3`}
                      </button>
                    ))}
                    <button
                      type="button"
                      aria-label={`Move ${panel.title} earlier`}
                      disabled={index === 0}
                      onClick={() => nudge(panel.id, -1)}
                      className="ml-1 flex size-6 items-center justify-center border text-muted-foreground hover:text-foreground disabled:opacity-30"
                    >
                      <ArrowLeft className="size-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${panel.title} later`}
                      disabled={index === ordered.length - 1}
                      onClick={() => nudge(panel.id, 1)}
                      className="flex size-6 items-center justify-center border text-muted-foreground hover:text-foreground disabled:opacity-30"
                    >
                      <ArrowRight className="size-3" />
                    </button>
                  </div>
                )}
              </header>
              {typeof panel.content === "function" ? panel.content(editing) : panel.content}
            </section>
          );
        })}
      </div>
    </div>
  );
}
