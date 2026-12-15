import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@vehicle-monitoring/api/routers/index";
import { useSyncExternalStore } from "react";

export type Workspace = inferRouterOutputs<AppRouter>["workspace"]["list"][number];

const KEY = "voc-workspace";

/** The workspace this browser works in. Null is the anonymous demo, undefined is not known yet. */
export const useActiveWorkspaceId = (): string | null | undefined =>
  useSyncExternalStore(
    () => () => undefined,
    () => {
      try {
        return localStorage.getItem(KEY);
      } catch {
        return null;
      }
    },
    () => undefined,
  );

/**
 * Opens the map on a workspace, or on the demo. The page loads again on purpose: roads, map and
 * worker all belong to one fleet, and none of it may leak into the next.
 */
export function openWorkspace(id: string | null) {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    // Without storage the choice cannot be remembered, and the demo opens.
  }
  window.location.assign("/");
}
