"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  SOC_PERMISSIONS,
  SOC_ROLE_INFO,
  SOC_ROLES,
  socCan,
  type SocPermission,
  type SocRole,
} from "@vehicle-monitoring/voc-core/soc";
import { Check } from "lucide-react";
import { toast } from "sonner";

import { errorText, useTRPC } from "@/lib/api";

import { LoadError, Loading, PageTitle, Section, selectClass, tdClass, thClass } from "./parts";
import { useMe } from "./shell";

export function Team() {
  const me = useMe();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data, error, refetch } = useQuery(
    trpc.soc.team.queryOptions(undefined, { refetchInterval: 10_000 }),
  );
  const setRole = useMutation(
    trpc.soc.setRole.mutationOptions({
      onError: (e) => toast.error(errorText(e)),
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.soc.pathKey() }),
    }),
  );
  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;
  const waiting = data.filter((u) => !u.role).length;
  return (
    <>
      <PageTitle title="Team">
        {waiting === 0
          ? "Nobody is waiting for access"
          : `${waiting} ${waiting === 1 ? "account has" : "accounts have"} no access`}
      </PageTitle>
      <div className="overflow-x-auto border bg-card">
        <table className="w-full text-sm">
          <thead className="border-b">
            <tr>
              <th className={thClass}>Person</th>
              <th className={thClass}>Role</th>
            </tr>
          </thead>
          <tbody>
            {data.map((u) => (
              <tr key={u.id} className="border-b last:border-b-0">
                <td className={tdClass}>
                  <span className="font-semibold">{u.name}</span>
                  <span className="block text-xs text-muted-foreground">{u.email}</span>
                </td>
                <td className={tdClass}>
                  {u.fixed || u.id === me.id ? (
                    <>
                      {SOC_ROLE_INFO[u.role ?? "admin"].label}
                      <span className="block text-xs text-muted-foreground">
                        {u.fixed ? "Set in the server settings" : "You cannot change your own role"}
                      </span>
                    </>
                  ) : (
                    <select
                      aria-label={`Role for ${u.name}`}
                      className={selectClass}
                      value={u.role ?? ""}
                      disabled={setRole.isPending}
                      onChange={(e) =>
                        setRole.mutate({ userId: u.id, role: (e.target.value || null) as SocRole | null })
                      }
                    >
                      <option value="">No access</option>
                      {SOC_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {SOC_ROLE_INFO[r].label}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Section title="What each role can do">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b">
              <tr>
                <th className={thClass}>Permission</th>
                {SOC_ROLES.map((r) => (
                  <th key={r} className={thClass}>
                    {SOC_ROLE_INFO[r].label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(Object.keys(SOC_PERMISSIONS) as SocPermission[]).map((p) => (
                <tr key={p} className="border-b last:border-b-0">
                  <td className={tdClass}>{SOC_PERMISSIONS[p]}</td>
                  {SOC_ROLES.map((r) => (
                    <td key={r} className={tdClass}>
                      {socCan(r, p) ? (
                        <Check className="size-4" aria-label="Yes" />
                      ) : (
                        <span className="text-muted-foreground">No</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}
