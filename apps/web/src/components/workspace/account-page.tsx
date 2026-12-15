"use client";

import { buttonVariants } from "@vehicle-monitoring/ui/components/button";
import Link from "next/link";

import Loader from "@/components/loader";
import { authClient } from "@/lib/auth-client";

/** A page that needs an account. Access itself is checked by the API on every request. */
export function AccountPage({
  title,
  note,
  signInNote,
  children,
}: {
  title: string;
  note?: React.ReactNode;
  signInNote: string;
  children: React.ReactNode;
}) {
  const { data: session, isPending } = authClient.useSession();
  if (isPending) return <Loader />;
  return (
    <main className="mx-auto w-full max-w-3xl space-y-8 p-6 text-sm">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {note && <p className="text-muted-foreground">{note}</p>}
      </header>
      {session ? (
        children
      ) : (
        <div className="space-y-3">
          <p>{signInNote}</p>
          <Link href="/login" className={buttonVariants()}>
            Sign in or create an account
          </Link>
        </div>
      )}
    </main>
  );
}

export function Panel({
  title,
  note,
  children,
}: {
  title: string;
  note?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3 border-t pt-5">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{title}</h2>
        {note && <p className="text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  );
}

export const selectClass =
  "h-8 border bg-background px-2 text-xs outline-none focus-visible:border-ring disabled:opacity-50";
