"use client";

import { useMutation } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { useEffect, useState } from "react";

import { forgetInvite, takeInviteFromLink } from "@/lib/after-sign-in";
import { openWorkspace } from "@/lib/workspace";
import { useTRPC } from "@/utils/trpc";

import { AccountPage } from "./account-page";

export function JoinWorkspace() {
  const [token, setToken] = useState<string | null>();
  useEffect(() => setToken(takeInviteFromLink()), []);
  return (
    <AccountPage
      title="Join a workspace"
      signInNote="Sign in first. Your invitation is kept while you do."
    >
      {token === undefined ? null : token ? (
        <Accept token={token} />
      ) : (
        <p>This link has no invitation in it. Ask the owner of the workspace for a new link.</p>
      )}
    </AccountPage>
  );
}

function Accept({ token }: { token: string }) {
  const trpc = useTRPC();
  const accept = useMutation(
    trpc.workspace.acceptInvite.mutationOptions({
      onSuccess: ({ id }) => {
        forgetInvite();
        openWorkspace(id);
      },
      // A used or expired link must not bring the person back here after every sign-in.
      onError: forgetInvite,
    }),
  );
  return (
    <div className="space-y-3">
      <p>You were invited to share a fleet. Its members will see your name and email address.</p>
      {accept.isError && (
        <p role="alert" className="text-destructive">
          {accept.error.message}
        </p>
      )}
      <Button
        onClick={() => accept.mutate({ token })}
        disabled={accept.isPending || accept.isSuccess}
      >
        Join
      </Button>
    </div>
  );
}
