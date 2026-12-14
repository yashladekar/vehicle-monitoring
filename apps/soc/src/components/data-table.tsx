"use client";

import { Checkbox } from "@vehicle-monitoring/ui/components/checkbox";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  Columns3,
  GripVertical,
  Loader2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export type DataColumn<T> = {
  id: string;
  header: string;
  width?: number;
  minWidth?: number;
  align?: "left" | "right";
  sortable?: boolean;
  sortValue?: (row: T) => string | number;
  render: (row: T) => React.ReactNode;
  className?: string;
  grow?: boolean;
};

export type SortState = { id: string; dir: "asc" | "desc" } | null;

type Stored = { widths: Record<string, number>; order: string[]; hidden: string[] };

const DEFAULT_WIDTH = 160;
const SELECT_WIDTH = 40;
const HEADER_HEIGHT = 36;

const storageKeyFor = (key: string) => `soc-table:${key}`;

export function DataTable<T>({
  storageKey,
  columns,
  rows,
  rowKey,
  height = "min(70vh, 720px)",
  rowHeight = 44,
  loading = false,
  hasNextPage = false,
  onLoadMore,
  empty = "Nothing to show.",
  sortable = false,
  sort = null,
  onSortChange,
  initialSort = null,
  selectable = false,
  selected,
  onSelectedChange,
  toolbar,
  footer,
  resetKey,
}: {
  storageKey: string;
  columns: DataColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  height?: number | string;
  rowHeight?: number;
  loading?: boolean;
  hasNextPage?: boolean;
  onLoadMore?: () => void;
  empty?: React.ReactNode;
  sortable?: boolean;
  sort?: SortState;
  onSortChange?: (sort: SortState) => void;
  initialSort?: SortState;
  selectable?: boolean;
  selected?: Set<string>;
  onSelectedChange?: (selected: Set<string>) => void;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  /** Change this when the filter/sort changes to return the body to the top. */
  resetKey?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const draggedColumn = useRef<string | null>(null);
  const lastLoad = useRef(0);
  const columnIds = useMemo(() => columns.map((column) => column.id), [columns]);
  const [widths, setWidths] = useState<Record<string, number>>(() =>
    Object.fromEntries(columns.map((column) => [column.id, column.width ?? DEFAULT_WIDTH])),
  );
  const [order, setOrder] = useState<string[]>(columnIds);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [mounted, setMounted] = useState(false);
  const [internalSort, setInternalSort] = useState<SortState>(initialSort);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(560);
  const [overColumn, setOverColumn] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKeyFor(storageKey));
      const saved = raw ? (JSON.parse(raw) as Stored) : null;
      if (saved) {
        const known = new Set(columnIds);
        setOrder([
          ...saved.order.filter((id) => known.has(id)),
          ...columnIds.filter((id) => !saved.order.includes(id)),
        ]);
        setWidths((current) => {
          const next = { ...current };
          for (const id of columnIds) {
            const width = saved.widths[id];
            if (typeof width === "number" && Number.isFinite(width))
              next[id] = Math.max(60, width);
          }
          return next;
        });
        setHidden(new Set(saved.hidden.filter((id) => known.has(id))));
      }
    } catch {
      // A corrupt or unavailable store simply falls back to the defaults.
    }
    setMounted(true);
    // Column ids are stable for a given table; reading the first set is enough.
  }, [storageKey]);

  useEffect(() => {
    if (!mounted) return;
    try {
      localStorage.setItem(
        storageKeyFor(storageKey),
        JSON.stringify({ widths, order, hidden: [...hidden] } satisfies Stored),
      );
    } catch {
      // Storage can be full or blocked; the table still works.
    }
  }, [mounted, storageKey, widths, order, hidden]);

  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!hasRows) return;
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setViewport(element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasRows]);

  useEffect(() => {
    if (!resetKey || !scrollRef.current) return;
    scrollRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [resetKey]);

  const ordered = useMemo(() => {
    const byId = new Map(columns.map((column) => [column.id, column]));
    const list = order
      .map((id) => byId.get(id))
      .filter((column): column is DataColumn<T> => !!column && !hidden.has(column.id));
    for (const column of columns)
      if (!order.includes(column.id) && !hidden.has(column.id)) list.push(column);
    return list;
  }, [columns, order, hidden]);

  const widthOf = (column: DataColumn<T>) =>
    widths[column.id] ?? column.width ?? DEFAULT_WIDTH;

  const totalWidth =
    ordered.reduce((sum, column) => sum + widthOf(column), 0) + (selectable ? SELECT_WIDTH : 0);

  const activeSort = onSortChange ? sort : internalSort;
  const sorted = useMemo(() => {
    if (onSortChange || !activeSort) return rows;
    const column = columns.find((candidate) => candidate.id === activeSort.id);
    if (!column?.sortValue) return rows;
    const direction = activeSort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const left = column.sortValue!(a);
      const right = column.sortValue!(b);
      return left < right ? -direction : left > right ? direction : 0;
    });
  }, [rows, activeSort, onSortChange, columns]);

  const setSort = (column: DataColumn<T>) => {
    if (!sortable || !column.sortable) return;
    const next: SortState =
      activeSort?.id === column.id
        ? activeSort.dir === "asc"
          ? { id: column.id, dir: "desc" }
          : null
        : { id: column.id, dir: "asc" };
    if (onSortChange) onSortChange(next);
    else setInternalSort(next);
  };

  const startResize = (event: React.PointerEvent, column: DataColumn<T>) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = widthOf(column);
    const minimum = column.minWidth ?? 80;
    const move = (pointer: PointerEvent) =>
      setWidths((current) => ({
        ...current,
        [column.id]: Math.max(minimum, startWidth + pointer.clientX - startX),
      }));
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
  };

  const moveColumn = (source: string, target: string) => {
    if (source === target) return;
    setOrder((current) => {
      const next = current.filter((id) => id !== source);
      const at = next.indexOf(target);
      next.splice(at < 0 ? next.length : at, 0, source);
      return next;
    });
  };

  const toggleHidden = (id: string) => {
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (current.size < columnIds.length - 1) next.add(id);
      return next;
    });
  };

  const loadedIds = rows.map(rowKey);
  const allSelected =
    selectable && loadedIds.length > 0 && loadedIds.every((id) => selected?.has(id));
  const toggleAll = () => {
    if (!onSelectedChange) return;
    const next = new Set(selected);
    for (const id of loadedIds) {
      if (allSelected) next.delete(id);
      else next.add(id);
    }
    onSelectedChange(next);
  };
  const toggleRow = (id: string) => {
    if (!onSelectedChange) return;
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectedChange(next);
  };

  const bodyScroll = Math.max(0, scrollTop - HEADER_HEIGHT);
  const start = Math.max(0, Math.floor(bodyScroll / rowHeight) - 6);
  const end = Math.min(
    sorted.length,
    Math.ceil((bodyScroll + viewport) / rowHeight) + 6,
  );

  const columnMenu = (
    <details className="relative shrink-0">
      <summary className="flex h-7 cursor-pointer list-none items-center gap-1.5 border px-2 text-xs text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
        <Columns3 className="size-3.5" />
        Columns
      </summary>
      <div className="absolute right-0 z-40 mt-1 w-44 border bg-popover p-1.5 shadow-md">
        {columns.map((column) => (
          <label
            key={column.id}
            className="flex cursor-pointer items-center gap-2 px-1.5 py-1 text-xs hover:bg-muted"
          >
            <input
              type="checkbox"
              checked={!hidden.has(column.id)}
              onChange={() => toggleHidden(column.id)}
              className="accent-foreground"
            />
            <span className="truncate">{column.header}</span>
          </label>
        ))}
      </div>
    </details>
  );

  return (
    <div className="border bg-card">
      <div className="flex min-h-10 flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {toolbar}
        </div>
        <div className="ml-auto flex items-center gap-2">{columnMenu}</div>
      </div>
      {rows.length === 0 ? (
        <p className="p-6 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div
          ref={scrollRef}
          onScroll={(event) => {
            const element = event.currentTarget;
            setScrollTop(element.scrollTop);
            const nearEnd =
              element.scrollHeight - element.scrollTop - element.clientHeight < rowHeight * 6;
            if (nearEnd && hasNextPage && !loading && onLoadMore && Date.now() - lastLoad.current > 400) {
              lastLoad.current = Date.now();
              onLoadMore();
            }
          }}
          style={{ height }}
          className="overflow-auto"
        >
          <div role="grid" aria-rowcount={sorted.length} style={{ minWidth: totalWidth }}>
            <div
              role="row"
              className="sticky top-0 z-20 flex border-b bg-card"
              style={{ minWidth: totalWidth }}
            >
              {selectable && (
                <div
                  role="columnheader"
                  className="sticky left-0 z-30 flex w-10 shrink-0 items-center justify-center border-r bg-card"
                >
                  <Checkbox
                    aria-label="Select all loaded rows"
                    checked={allSelected}
                    onCheckedChange={toggleAll}
                  />
                </div>
              )}
              {ordered.map((column) => {
                const sortDir = activeSort?.id === column.id ? activeSort.dir : null;
                return (
                  <div
                    key={column.id}
                    role="columnheader"
                    aria-sort={
                      sortDir === "asc" ? "ascending" : sortDir === "desc" ? "descending" : "none"
                    }
                    onDragOver={(event) => {
                      event.preventDefault();
                      setOverColumn(column.id);
                    }}
                    onDragLeave={() => setOverColumn(null)}
                    onDrop={(event) => {
                      event.preventDefault();
                      const source = draggedColumn.current ?? event.dataTransfer.getData("text/plain");
                      if (source) moveColumn(source, column.id);
                      draggedColumn.current = null;
                      setOverColumn(null);
                    }}
                    className={cn(
                      "group relative flex h-9 shrink-0 items-center gap-1 px-2",
                      column.align === "right" && "justify-end",
                      column.grow && "flex-1",
                      overColumn === column.id && "bg-secondary",
                    )}
                    style={{ width: widthOf(column), minWidth: column.minWidth ?? widthOf(column) }}
                  >
                    <span
                      draggable
                      aria-hidden
                      onDragStart={(event) => {
                        event.stopPropagation();
                        draggedColumn.current = column.id;
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", column.id);
                      }}
                      onDragEnd={() => {
                        draggedColumn.current = null;
                        setOverColumn(null);
                      }}
                      className="cursor-grab text-muted-foreground opacity-0 group-hover:opacity-60"
                    >
                      <GripVertical className="size-3" />
                    </span>
                    {sortable && column.sortable ? (
                      <button
                        type="button"
                        onClick={() => setSort(column)}
                        className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
                      >
                        <span className="truncate">{column.header}</span>
                        {sortDir ? (
                          sortDir === "asc" ? (
                            <ArrowUp className="size-3 shrink-0" />
                          ) : (
                            <ArrowDown className="size-3 shrink-0" />
                          )
                        ) : (
                          <ChevronsUpDown className="size-3 shrink-0 opacity-40" />
                        )}
                      </button>
                    ) : (
                      <span className="truncate text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                        {column.header}
                      </span>
                    )}
                    <span
                      onPointerDown={(event) => startResize(event, column)}
                      className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-ring/50"
                    />
                  </div>
                );
              })}
            </div>
            <div className="relative" style={{ height: sorted.length * rowHeight }}>
              {sorted.slice(start, end).map((row, offset) => {
                const index = start + offset;
                const key = rowKey(row);
                return (
                  <div
                    key={key}
                    role="row"
                    className="group absolute left-0 flex w-full border-b hover:bg-muted/60"
                    style={{ top: index * rowHeight, height: rowHeight, minWidth: totalWidth }}
                  >
                    {selectable && (
                      <div
                        role="gridcell"
                        className="sticky left-0 z-10 flex w-10 shrink-0 items-center justify-center border-r bg-card group-hover:bg-muted"
                      >
                        <Checkbox
                          aria-label="Select row"
                          checked={selected?.has(key) ?? false}
                          onCheckedChange={() => toggleRow(key)}
                        />
                      </div>
                    )}
                    {ordered.map((column) => (
                      <div
                        key={column.id}
                        role="gridcell"
                        className={cn(
                          "flex min-w-0 items-center px-3 text-sm",
                          column.align === "right" && "justify-end text-right",
                          column.grow && "flex-1",
                          column.className,
                        )}
                        style={{ width: widthOf(column), minWidth: column.minWidth ?? widthOf(column) }}
                      >
                        {column.render(row)}
                      </div>
                    ))}
                  </div>
                );
              })}
              {loading && (
                <div className="pointer-events-none sticky bottom-2 left-1/2 z-30 flex w-fit -translate-x-1/2 items-center gap-1.5 border bg-popover px-2 py-1 text-[11px] text-muted-foreground shadow">
                  <Loader2 className="size-3 animate-spin" />
                  Loading
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {footer && (
        <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
          {footer}
        </div>
      )}
    </div>
  );
}
