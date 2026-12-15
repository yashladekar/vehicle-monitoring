"use client";

import { useQuery } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { Button, buttonVariants } from "@vehicle-monitoring/ui/components/button";
import Link from "next/link";
import { useEffect } from "react";

import { openWorkspace, type Workspace } from "@/lib/workspace";
import { retryLocation, stayAt, usePlace } from "@/simulation/place";
import { useTRPC } from "@/utils/trpc";

import { Splash } from "./splash";

const isSignedOut = (error: unknown) =>
  error instanceof TRPCClientError && (error.data as { code?: string } | null)?.code === "UNAUTHORIZED";

/**
 * Shows the fleet only once the workspace and its streets are known. Starting earlier would save
 * faults from the demo city into a workspace that lives somewhere else.
 */
export function WorkspaceGate({
  id,
  children,
}: {
  id: string;
  children: (workspace: Workspace) => React.ReactNode;
}) {
  const trpc = useTRPC();
  const list = useQuery({
    ...trpc.workspace.list.queryOptions(),
    meta: { silent: true },
    retry: (failures, error) => !isSignedOut(error) && failures < 2,
    // The fleet must not restart because the list was loaded again in the background.
    staleTime: Infinity,
  });
  const workspace = list.data?.find((w) => w.id === id);
  const home = workspace?.home ?? null;
  const ready = usePlace((s) => s.place !== null);
  const status = usePlace((s) => s.status);
  useEffect(() => {
    if (home) stayAt(home);
  }, [home]);

  if (list.isPending) return <Splash>Opening the workspace…</Splash>;
  if (list.isError && !list.data)
    return isSignedOut(list.error) ? (
      <Refused title="Sign in to open this workspace">
        <Link href="/login" className={buttonVariants()}>
          Sign in
        </Link>
      </Refused>
    ) : (
      <Refused title="The workspace could not be opened" note="The backend is unreachable.">
        <Button onClick={() => void list.refetch()} disabled={list.isFetching}>
          Try again
        </Button>
      </Refused>
    );
  if (!workspace)
    return (
      <Refused
        title="You cannot open this workspace"
        note="It was deleted, or this account is not a member."
      >
        <Link href="/dashboard" className={buttonVariants()}>
          My workspaces
        </Link>
      </Refused>
    );
  if (home && !ready)
    return status === "failed" || status === "sparse" ? (
      <Refused title={`The roads for ${workspace.name} could not be loaded`}>
        <Button onClick={retryLocation}>Try again</Button>
      </Refused>
    ) : (
      <Splash>
        <p role="status">
          Loading the roads for {workspace.name}. The first visit can take a minute.
        </p>
      </Splash>
    );
  return children(workspace);
}

/** Always leaves a way back to the demo, which needs neither an account nor the backend. */
function Refused({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <Splash>
      <h1 className="text-lg font-semibold text-foreground">{title}</h1>
      {note && <p>{note}</p>}
      <div className="flex justify-center gap-2">
        {children}
        <Button variant="outline" onClick={() => openWorkspace(null)}>
          Open the demo
        </Button>
      </div>
    </Splash>
  );
}
