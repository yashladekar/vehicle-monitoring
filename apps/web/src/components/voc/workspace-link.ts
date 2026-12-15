import type { WorkspaceEvent } from "@vehicle-monitoring/voc-core";

export const POLL_MS = 4000;
export const RETRY_MS = 15_000;

type Page = { cursor: number; events: (WorkspaceEvent & { own: boolean })[] };

/**
 * Tells this page what other people and apps changed in the workspace. Driven by snapshots like the
 * other links, so it keeps up while the tab is hidden.
 */
export function createWorkspaceLink({
  pull,
  apply,
  now = Date.now,
}: {
  pull: (after: number | undefined) => Promise<Page>;
  apply: (events: WorkspaceEvent[]) => Promise<void>;
  now?: () => number;
}) {
  let cursor: number | undefined;
  let busy = false;
  let nextAt = 0;
  return {
    /** Call before loading the saved state, so nothing that happens meanwhile is missed. */
    async begin() {
      cursor = (await pull(undefined)).cursor;
    },
    async poll() {
      if (cursor === undefined || busy || now() < nextAt) return;
      busy = true;
      nextAt = now() + POLL_MS;
      try {
        const page = await pull(cursor);
        const others = page.events.filter((e) => !e.own);
        // The cursor moves on only once the changes are in, so a failure is tried again.
        if (others.length > 0) await apply(others);
        cursor = page.cursor;
      } catch (error) {
        console.warn("Changes by others could not be loaded", error);
        nextAt = now() + RETRY_MS;
      } finally {
        busy = false;
      }
    },
  };
}
