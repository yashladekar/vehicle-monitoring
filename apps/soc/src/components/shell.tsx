"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { SOC_ROLE_INFO, socCan, type SocPermission } from "@vehicle-monitoring/voc-core/soc";
import { Moon, Sun } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { createContext, useContext, useEffect } from "react";
import { toast } from "sonner";

import { authClient, errorCode, type Outputs, useTRPC } from "@/lib/api";

import { LoadError, Loading } from "./parts";

const MeContext = createContext<Outputs["me"] | null>(null);
export function useMe() {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe must be used inside Shell");
  return { ...me, can: (permission: SocPermission) => socCan(me.role, permission) };
}

const NAV = [
  { href: "/", label: "Overview", needs: "read" },
  { href: "/alerts", label: "Alerts", needs: "read" },
  { href: "/vehicles", label: "Vehicles", needs: "read" },
  { href: "/matrix", label: "Threat matrix", needs: "read" },
  { href: "/audit", label: "Audit log", needs: "audit" },
  { href: "/team", label: "Team", needs: "manage" },
] as const satisfies readonly { href: string; label: string; needs: SocPermission }[];

/** Signs in, checks the role, and only then shows a page. The API checks again on every request. */
export function Shell({ children }: { children: React.ReactNode }) {
  const trpc = useTRPC();
  const router = useRouter();
  const path = usePathname();
  const me = useQuery(trpc.soc.me.queryOptions(undefined, { refetchInterval: 30_000 }));
  const signedOut = errorCode(me.error) === "UNAUTHORIZED";
  useEffect(() => {
    if (signedOut) router.replace("/login");
  }, [signedOut, router]);

  if (signedOut || me.isPending) return <Loading />;
  if (!me.data)
    return (
      <main className="mx-auto max-w-md p-6 pt-24">
        <LoadError error={me.error} retry={() => void me.refetch()} />
      </main>
    );
  const { role } = me.data;
  if (!role) return <NoAccess email={me.data.email} recheck={() => void me.refetch()} />;

  const page = NAV.find((n) => (n.href === "/" ? path === "/" : path.startsWith(n.href)));
  return (
    <MeContext value={me.data}>
      <div className="min-h-svh">
        <header className="flex flex-wrap items-center gap-x-6 border-b bg-card px-4">
          <p className="py-2.5 text-[15px] font-semibold whitespace-nowrap">Vehicle SOC</p>
          <nav
            aria-label="Main"
            className="-mb-px flex gap-5 overflow-x-auto [scrollbar-width:none] max-lg:order-3 max-lg:w-full"
          >
            {NAV.filter((n) => socCan(role, n.needs)).map((n) => (
              <Link
                key={n.href}
                href={n.href}
                aria-current={n === page ? "page" : undefined}
                className="border-b-2 border-transparent py-3 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground aria-[current]:border-foreground aria-[current]:text-foreground"
              >
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-xs">
            <p className="max-sm:hidden">
              {me.data.name}{" "}
              <span className="text-muted-foreground">{SOC_ROLE_INFO[role].label}</span>
            </p>
            <ThemeButton />
            <SignOut />
          </div>
        </header>
        <main className="mx-auto max-w-[90rem] space-y-5 p-4 lg:p-6">
          {page && !socCan(role, page.needs) ? (
            <p className="border bg-card p-6 text-sm">Your role does not include this page.</p>
          ) : (
            children
          )}
        </main>
      </div>
    </MeContext>
  );
}

function ThemeButton() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label="Switch between light and dark"
      onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
    >
      <Sun className="hidden dark:block" />
      <Moon className="dark:hidden" />
    </Button>
  );
}

function SignOut() {
  const router = useRouter();
  const queryClient = useQueryClient();
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={async () => {
        const { error } = await authClient.signOut();
        if (error) {
          toast.error("You are still signed in. Try again.");
          return;
        }
        // The next person on this computer must not see cached alerts.
        router.replace("/login");
        queryClient.clear();
      }}
    >
      Sign out
    </Button>
  );
}

function NoAccess({ email, recheck }: { email: string; recheck: () => void }) {
  return (
    <main className="mx-auto max-w-md space-y-4 p-6 pt-24">
      <h1 className="text-2xl font-semibold tracking-tight">Waiting for access</h1>
      <p className="text-sm text-muted-foreground">
        You are signed in as <span className="text-foreground">{email}</span>, but this account has
        no SOC role yet. Ask an admin to give you one on the Team page.
      </p>
      <div className="flex gap-2">
        <Button onClick={recheck}>Check again</Button>
        <SignOut />
      </div>
    </main>
  );
}
