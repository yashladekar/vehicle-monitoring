"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { Input } from "@vehicle-monitoring/ui/components/input";
import {
  WORKSPACE_ROLE_INFO,
  WORKSPACE_ROLES,
  type WorkspaceRole,
  workspaceCan,
} from "@vehicle-monitoring/voc-core";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { authClient } from "@/lib/auth-client";
import { openWorkspace, type Workspace } from "@/lib/workspace";
import { useTRPC } from "@/utils/trpc";

import { AccountPage, Panel, selectClass } from "./account-page";
import { ApiKeys, Webhooks } from "./connections";
import { Secret } from "./secret";
import { useSettled } from "./use-settled";

export function WorkspaceSettings({ id }: { id: string }) {
  return (
    <AccountPage title="Workspace" signInNote="Sign in to see this workspace.">
      <Settings id={id} />
    </AccountPage>
  );
}

function Settings({ id }: { id: string }) {
  const trpc = useTRPC();
  const list = useQuery(trpc.workspace.list.queryOptions());
  if (list.isError) return <p>The workspace could not be loaded. {list.error.message}</p>;
  if (!list.data) return <p role="status">Loading the workspace…</p>;
  const workspace = list.data.find((w) => w.id === id);
  if (!workspace) return <p>It was deleted, or this account is not a member.</p>;
  const owner = workspaceCan(workspace.role, "manage");
  return (
    <>
      <General key={workspace.name} workspace={workspace} owner={owner} />
      <Members workspaceId={id} owner={owner} />
      {owner && (
        <>
          <Invites workspaceId={id} />
          <ApiKeys workspaceId={id} />
          <Webhooks workspaceId={id} />
        </>
      )}
      <Leave workspace={workspace} owner={owner} />
    </>
  );
}

function General({ workspace, owner }: { workspace: Workspace; owner: boolean }) {
  const trpc = useTRPC();
  const [name, setName] = useState(workspace.name);
  const rename = useMutation(trpc.workspace.rename.mutationOptions(useSettled()));
  return (
    <div className="flex flex-wrap items-end gap-3">
      {owner ? (
        <form
          className="flex min-w-64 flex-1 items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            rename.mutate({ workspaceId: workspace.id, name });
          }}
        >
          <label className="flex-1 space-y-1.5">
            <span>Name</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              minLength={2}
              maxLength={60}
              required
            />
          </label>
          <Button
            type="submit"
            variant="outline"
            disabled={rename.isPending || name.trim() === workspace.name}
          >
            Rename
          </Button>
        </form>
      ) : (
        <p className="flex-1 text-lg font-medium">{workspace.name}</p>
      )}
      <Button onClick={() => openWorkspace(workspace.id)}>Open map</Button>
    </div>
  );
}

function RoleSelect({
  value,
  onChange,
  label,
  disabled,
}: {
  value: WorkspaceRole;
  onChange: (role: WorkspaceRole) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as WorkspaceRole)}
      className={selectClass}
    >
      {WORKSPACE_ROLES.map((role) => (
        <option key={role} value={role}>
          {WORKSPACE_ROLE_INFO[role].label}
        </option>
      ))}
    </select>
  );
}

function Members({ workspaceId, owner }: { workspaceId: string; owner: boolean }) {
  const trpc = useTRPC();
  const { data: session } = authClient.useSession();
  const members = useQuery(trpc.workspace.members.queryOptions({ workspaceId }));
  const settled = useSettled();
  const setRole = useMutation(trpc.workspace.setMemberRole.mutationOptions(settled));
  const remove = useMutation(trpc.workspace.removeMember.mutationOptions(settled));
  return (
    <Panel title="People">
      <ul className="divide-y border-y">
        {members.data?.map((m) => {
          const self = m.userId === session?.user.id;
          return (
            <li key={m.userId} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {m.name}
                  {self && " (you)"}
                </p>
                <p className="truncate text-muted-foreground">{m.email}</p>
              </div>
              {owner && !self ? (
                <>
                  <RoleSelect
                    label={`Role of ${m.name}`}
                    value={m.role}
                    disabled={setRole.isPending}
                    onChange={(role) => setRole.mutate({ workspaceId, userId: m.userId, role })}
                  />
                  <Button
                    variant="outline"
                    disabled={remove.isPending}
                    onClick={() => {
                      if (window.confirm(`Remove ${m.name} from this workspace?`))
                        remove.mutate({ workspaceId, userId: m.userId });
                    }}
                  >
                    Remove
                  </Button>
                </>
              ) : (
                <span className="text-muted-foreground">{WORKSPACE_ROLE_INFO[m.role].label}</span>
              )}
            </li>
          );
        })}
      </ul>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {WORKSPACE_ROLES.map((role) => (
          <div key={role} className="contents">
            <dt className="font-medium">{WORKSPACE_ROLE_INFO[role].label}</dt>
            <dd>{WORKSPACE_ROLE_INFO[role].can}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

function Invites({ workspaceId }: { workspaceId: string }) {
  const trpc = useTRPC();
  const [role, setRole] = useState<WorkspaceRole>("operator");
  const invites = useQuery(trpc.workspace.invites.queryOptions({ workspaceId }));
  const settled = useSettled();
  const invite = useMutation(trpc.workspace.invite.mutationOptions(settled));
  const withdraw = useMutation(trpc.workspace.withdrawInvite.mutationOptions(settled));
  return (
    <Panel
      title="Invite someone"
      note="The link works for one person and for 7 days. Whoever has it can join, so send it privately."
    >
      <div className="flex gap-2">
        <RoleSelect label="Role for the new member" value={role} onChange={setRole} />
        <Button disabled={invite.isPending} onClick={() => invite.mutate({ workspaceId, role })}>
          Create link
        </Button>
      </div>
      {invite.data && (
        <Secret
          label="Invitation link"
          value={`${window.location.origin}/join#${invite.data.token}`}
        />
      )}
      {invites.data && invites.data.length > 0 && (
        <ul className="divide-y border-y">
          {invites.data.map((i) => (
            <li key={i.id} className="flex items-center gap-3 py-2">
              <span className="flex-1">
                {WORKSPACE_ROLE_INFO[i.role].label}, open until{" "}
                {new Date(i.expiresAt).toLocaleDateString("en-GB")}
              </span>
              <Button
                variant="outline"
                disabled={withdraw.isPending}
                onClick={() => withdraw.mutate({ workspaceId, id: i.id })}
              >
                Withdraw
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Leave({ workspace, owner }: { workspace: Workspace; owner: boolean }) {
  const trpc = useTRPC();
  const router = useRouter();
  const { data: session } = authClient.useSession();
  const settled = useSettled();
  const done = {
    ...settled,
    onSuccess: async () => {
      router.push("/dashboard");
      await settled.onSuccess();
    },
  };
  const leave = useMutation(trpc.workspace.removeMember.mutationOptions(done));
  const remove = useMutation(trpc.workspace.remove.mutationOptions(done));
  const workspaceId = workspace.id;
  return (
    <Panel title="Leave or delete">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={leave.isPending || !session}
          onClick={() => {
            if (window.confirm(`Leave ${workspace.name}? You need a new invitation to come back.`))
              leave.mutate({ workspaceId, userId: session!.user.id });
          }}
        >
          Leave
        </Button>
        {owner && (
          <Button
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => {
              if (
                window.confirm(
                  `Delete ${workspace.name} for everyone? Its history, keys and webhooks are erased and cannot be brought back.`,
                )
              )
                remove.mutate({ workspaceId });
            }}
          >
            Delete workspace
          </Button>
        )}
      </div>
    </Panel>
  );
}
