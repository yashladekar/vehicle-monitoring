"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { Checkbox } from "@vehicle-monitoring/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vehicle-monitoring/ui/components/dropdown-menu";
import { Input } from "@vehicle-monitoring/ui/components/input";
import { WORKSPACE_ROLE_INFO } from "@vehicle-monitoring/voc-core";
import { Check, ChevronsUpDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { forgetDemoSession } from "@/lib/demo-session";
import { openWorkspace } from "@/lib/workspace";
import { usePlace } from "@/simulation/place";
import { useTRPC } from "@/utils/trpc";

import { useVoc } from "./voc-provider";

/** Switches between the demo and the fleets shared with this account. */
export function WorkspaceMenu() {
  const trpc = useTRPC();
  const router = useRouter();
  const { workspace } = useVoc();
  const { data: session } = authClient.useSession();
  const list = useQuery({
    ...trpc.workspace.list.queryOptions(),
    enabled: !!session,
    meta: { silent: true },
    retry: 1,
    staleTime: Infinity,
  });
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" className="max-w-56" />}>
          <span className="sr-only">Workspace:</span>
          <span className="truncate">{workspace?.name ?? "Demo"}</span>
          <ChevronsUpDown aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="voc dark w-64">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Fleets</DropdownMenuLabel>
            <Choice
              name="Demo"
              note="Only in this browser"
              active={workspace === null}
              onOpen={() => openWorkspace(null)}
            />
            {list.data?.map((w) => (
              <Choice
                key={w.id}
                name={w.name}
                note={WORKSPACE_ROLE_INFO[w.role].label}
                active={w.id === workspace?.id}
                onOpen={() => openWorkspace(w.id)}
              />
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          {session ? (
            <>
              {workspace ? (
                <DropdownMenuItem onClick={() => router.push(`/workspaces/${workspace.id}`)}>
                  People and connections
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={() => dialog.current?.showModal()}>
                  Save this fleet as a workspace…
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => router.push("/dashboard")}>
                All workspaces
              </DropdownMenuItem>
            </>
          ) : (
            <DropdownMenuItem onClick={() => router.push("/login?next=map")}>
              Sign in to share a fleet
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {session && !workspace && <CreateDialog ref={dialog} />}
    </>
  );
}

function Choice({
  name,
  note,
  active,
  onOpen,
}: {
  name: string;
  note: string;
  active: boolean;
  onOpen: () => void;
}) {
  return (
    <DropdownMenuItem onClick={active ? undefined : onOpen}>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{name}</span>
        <span className="block text-muted-foreground">{note}</span>
      </span>
      {active && <Check aria-label="Open now" />}
    </DropdownMenuItem>
  );
}

function CreateDialog({ ref }: { ref: React.RefObject<HTMLDialogElement | null> }) {
  const trpc = useTRPC();
  const { demoSessionId } = useVoc();
  const place = usePlace((s) => s.place);
  const [name, setName] = useState("");
  const [keep, setKeep] = useState(true);
  const create = useMutation(
    trpc.workspace.create.mutationOptions({
      onSuccess: ({ id }) => {
        if (keep) forgetDemoSession(place?.id);
        openWorkspace(id);
      },
      onError: (error) => toast.error("Workspace not created", { description: error.message }),
    }),
  );
  return (
    <dialog
      ref={ref}
      aria-labelledby="create-workspace"
      className="voc dark m-auto w-full max-w-md border p-5 text-sm backdrop:bg-black/60"
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({
            name,
            home: place ? { lat: place.lat, lng: place.lng } : null,
            claim: keep ? demoSessionId : undefined,
          });
        }}
      >
        <h2 id="create-workspace" className="text-base font-semibold">
          Save this fleet as a workspace
        </h2>
        <p className="text-muted-foreground">
          {place
            ? "Everyone you invite sees the fleet on these streets. The area is saved to about a kilometre, never your exact position."
            : "Everyone you invite sees the fleet in the demo city. To use real streets, allow your location first."}
        </p>
        <label className="block space-y-1.5">
          <span>Name</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            minLength={2}
            maxLength={60}
            required
            autoFocus
          />
        </label>
        <label className="flex items-center gap-2.5">
          <Checkbox checked={keep} onCheckedChange={(checked) => setKeep(checked === true)} />
          Keep the faults, zones and bookings of this demo
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <Button type="submit" disabled={create.isPending || create.isSuccess}>
            Create workspace
          </Button>
        </div>
      </form>
    </dialog>
  );
}
