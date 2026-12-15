"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { SOC_ROLE_INFO, socCan, type SocPermission, type SocRole } from "@vehicle-monitoring/voc-core/soc";
import {
  Bell,
  Car,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  ScrollText,
  Search,
  ShieldCheck,
  Sun,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { createContext, useContext, useEffect, useState } from "react";
import { toast } from "sonner";

import { authClient, errorCode, type Outputs, useTRPC } from "@/lib/api";

import { CommandPalette } from "./command-palette";
import { LoadError, Loading } from "./parts";

const MeContext = createContext<Outputs["me"] | null>(null);
export function useMe() {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe must be used inside Shell");
  return { ...me, can: (permission: SocPermission) => socCan(me.role, permission) };
}

const NAV = [
  { href: "/", label: "Overview", needs: "read", group: "Monitor", icon: LayoutDashboard },
  { href: "/alerts", label: "Alerts", needs: "read", group: "Monitor", icon: Bell },
  { href: "/vehicles", label: "Vehicles", needs: "read", group: "Monitor", icon: Car },
  { href: "/matrix", label: "Threat matrix", needs: "read", group: "Analyze", icon: LayoutGrid },
  { href: "/audit", label: "Audit log", needs: "audit", group: "Analyze", icon: ScrollText },
  { href: "/team", label: "Team", needs: "manage", group: "Admin", icon: Users },
] as const satisfies readonly {
  href: string;
  label: string;
  needs: SocPermission;
  group: string;
  icon: LucideIcon;
}[];

const GROUPS = ["Monitor", "Analyze", "Admin"] as const;

const isCurrent = (href: string, path: string) =>
  href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);

/** Signs in, checks the role, and only then shows a page. The API checks again on every request. */
export function Shell({ children }: { children: React.ReactNode }) {
  const trpc = useTRPC();
  const router = useRouter();
  const path = usePathname();
  const [mobile, setMobile] = useState(false);
  const [palette, setPalette] = useState(false);
  const me = useQuery(trpc.soc.me.queryOptions(undefined, { refetchInterval: 30_000 }));
  const signedOut = errorCode(me.error) === "UNAUTHORIZED";
  useEffect(() => {
    if (signedOut) router.replace("/login");
  }, [signedOut, router]);
  useEffect(() => setMobile(false), [path]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPalette((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (signedOut || me.isPending) return <Loading />;
  if (!me.data)
    return (
      <main className="mx-auto max-w-md p-6 pt-24">
        <LoadError error={me.error} retry={() => void me.refetch()} />
      </main>
    );
  const { role } = me.data;
  if (!role) return <NoAccess {...me.data} recheck={() => void me.refetch()} />;

  const page = NAV.find((item) => isCurrent(item.href, path));
  const allowed = NAV.filter((item) => socCan(role, item.needs));

  return (
    <MeContext value={me.data}>
      <div className="min-h-svh lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
        <Sidebar
          role={role}
          path={path}
          me={me.data}
          className="sticky top-0 hidden h-svh lg:flex"
        />

        {mobile && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <button
              type="button"
              aria-label="Close menu"
              className="absolute inset-0 bg-background/70 backdrop-blur-sm"
              onClick={() => setMobile(false)}
            />
            <Sidebar
              role={role}
              path={path}
              me={me.data}
              onNavigate={() => setMobile(false)}
              className="absolute inset-y-0 left-0 flex w-64 shadow-2xl"
            >
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Close menu"
                className="absolute top-2.5 right-2"
                onClick={() => setMobile(false)}
              >
                <X />
              </Button>
            </Sidebar>
          </div>
        )}

        <div className="flex min-w-0 flex-col">
          <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur lg:px-5">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Open menu"
              className="lg:hidden"
              onClick={() => setMobile(true)}
            >
              <Menu />
            </Button>
            <p className="truncate text-xs text-muted-foreground">
              SOC <span className="mx-1">/</span>
              <span className="text-foreground">{page?.label ?? "Overview"}</span>
            </p>
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={() => setPalette(true)}
                className="mr-1 hidden h-7 items-center gap-2 border border-input bg-card px-2 text-xs text-muted-foreground hover:text-foreground md:flex"
              >
                <Search className="size-3.5" />
                <span>Search</span>
                <kbd className="ml-4 border px-1 text-[10px]">⌘K</kbd>
              </button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Search"
                className="md:hidden"
                onClick={() => setPalette(true)}
              >
                <Search />
              </Button>
              <span className="mx-1 hidden items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-muted-foreground sm:flex">
                <span className="size-1.5 animate-pulse rounded-full bg-signal" />
                Live
              </span>
              <ThemeButton />
              <SignOut />
            </div>
          </header>
          <main className="mx-auto w-full max-w-[100rem] flex-1 space-y-5 p-4 lg:p-6">
            {page && !socCan(role, page.needs) ? (
              <p className="border bg-card p-6 text-sm">Your role does not include this page.</p>
            ) : (
              children
            )}
          </main>
        </div>
      </div>
      <CommandPalette
        open={palette}
        onClose={() => setPalette(false)}
        pages={allowed.map(({ href, label }) => ({ href, label }))}
      />
    </MeContext>
  );
}

function Sidebar({
  role,
  path,
  me,
  className,
  onNavigate,
  children,
}: {
  role: SocRole;
  path: string;
  me: Outputs["me"];
  className?: string;
  onNavigate?: () => void;
  children?: React.ReactNode;
}) {
  const initials = me.name
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <aside className={cn("flex-col border-r bg-card", className)}>
      {children}
      <Link href="/" className="flex h-12 items-center gap-2.5 border-b px-4">
        <span className="flex size-6 items-center justify-center bg-foreground text-background">
          <ShieldCheck className="size-4" />
        </span>
        <span className="leading-tight">
          <span className="block text-sm font-semibold">Vehicle SOC</span>
          <span className="block text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Fleet security
          </span>
        </span>
      </Link>
      <nav className="flex-1 overflow-y-auto p-2" aria-label="Main">
        {GROUPS.map((group) => {
          const items = NAV.filter((item) => item.group === group && socCan(role, item.needs));
          if (items.length === 0) return null;
          return (
            <div key={group} className="mb-4 last:mb-0">
              <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                {group}
              </p>
              <ul className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  const current = isCurrent(item.href, path);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={current ? "page" : undefined}
                        onClick={onNavigate}
                        className={cn(
                          "relative flex items-center gap-2.5 px-2.5 py-1.5 text-sm transition-colors",
                          current
                            ? "bg-secondary text-foreground"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        {current && <span className="absolute inset-y-1 left-0 w-0.5 bg-foreground" />}
                        <Icon className="size-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
      <div className="border-t p-3">
        <div className="flex items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center border bg-secondary text-[11px] font-semibold">
            {initials || "?"}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium">{me.name}</p>
            <p className="truncate text-[10px] text-muted-foreground">
              {SOC_ROLE_INFO[role].label}
            </p>
          </div>
        </div>
        <p className="mt-3 flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <span className="size-1.5 rounded-full bg-signal" />
          Gateway connected
        </p>
      </div>
    </aside>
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
      size="icon-sm"
      variant="ghost"
      aria-label="Sign out"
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
      <LogOut />
    </Button>
  );
}

function NoAccess({ id, email, recheck }: { id: string; email: string; recheck: () => void }) {
  return (
    <main className="mx-auto max-w-md space-y-4 p-6 pt-24">
      <h1 className="text-2xl font-semibold tracking-tight">Waiting for access</h1>
      <p className="text-sm text-muted-foreground">
        You are signed in as <span className="text-foreground">{email}</span>, but this account has
        no SOC role yet. Ask an admin to give you one on the Team page.
      </p>
      <p className="text-sm text-muted-foreground">
        Setting up the first admin? Put this account ID in <code>SOC_ADMIN_USER_ID</code> on the
        server: <code className="select-all break-all text-foreground">{id}</code>
      </p>
      <div className="flex gap-2">
        <Button onClick={recheck}>Check again</Button>
        <SignOut />
      </div>
    </main>
  );
}
