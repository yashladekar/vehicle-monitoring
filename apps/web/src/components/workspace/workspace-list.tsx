"use client";

import { useQuery } from "@tanstack/react-query";
import { Button, buttonVariants } from "@vehicle-monitoring/ui/components/button";
import { WORKSPACE_ROLE_INFO } from "@vehicle-monitoring/voc-core";
import Link from "next/link";

import { openWorkspace } from "@/lib/workspace";
import { useTRPC } from "@/utils/trpc";

import { AccountPage } from "./account-page";

export function WorkspaceList() {
  return (
    <AccountPage
      title="Workspaces"
      note="A workspace is one fleet shared by several people and connected apps."
      signInNote="Sign in to see your workspaces."
    >
      <List />
    </AccountPage>
  );
}

function List() {
  const trpc = useTRPC();
  const list = useQuery(trpc.workspace.list.queryOptions());
  if (list.isError) return <p>Your workspaces could not be loaded. {list.error.message}</p>;
  if (!list.data) return <p role="status">Loading your workspaces…</p>;
  return (
    <>
      {list.data.length === 0 ? (
        <p>You have no workspaces yet.</p>
      ) : (
        <ul className="divide-y border-y">
          {list.data.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{w.name}</p>
                <p className="text-muted-foreground">
                  {WORKSPACE_ROLE_INFO[w.role].label},{" "}
                  {w.home ? `around ${w.home.lat.toFixed(2)}, ${w.home.lng.toFixed(2)}` : "demo city"}
                </p>
              </div>
              <Link href={`/workspaces/${w.id}`} className={buttonVariants({ variant: "outline" })}>
                People and connections
              </Link>
              <Button onClick={() => openWorkspace(w.id)}>Open map</Button>
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-3">
        <p className="text-muted-foreground">
          To make a new one, open the demo on the map and choose “Save this fleet as a workspace”. It
          keeps the streets you see there.
        </p>
        <Button variant="outline" onClick={() => openWorkspace(null)}>
          Open the demo
        </Button>
      </div>
    </>
  );
}
