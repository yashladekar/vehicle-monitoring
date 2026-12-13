"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { Input } from "@vehicle-monitoring/ui/components/input";
import { Label } from "@vehicle-monitoring/ui/components/label";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { authClient } from "@/lib/api";

export function LoginForm() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (form: FormData) => {
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    setBusy(true);
    setError(null);
    const result = await (
      creating
        ? authClient.signUp.email({ email, password, name: String(form.get("name")).trim() })
        : authClient.signIn.email({ email, password })
    ).catch(() => ({ error: { message: undefined } }));
    setBusy(false);
    if (result.error) {
      setError(result.error.message ?? "The server could not be reached. Try again in a moment.");
      return;
    }
    queryClient.clear();
    router.replace("/");
  };

  return (
    <main className="mx-auto w-full max-w-sm p-6 pt-[18vh]">
      <p className="text-sm font-semibold">Vehicle SOC</p>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">
        {creating ? "Create an account" : "Sign in"}
      </h1>
      {creating && (
        <p className="mt-2 text-sm text-muted-foreground">
          An admin has to give your account a role before you can see anything.
        </p>
      )}
      <form
        className="mt-6 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(new FormData(e.currentTarget));
        }}
      >
        {creating && (
          <div className="space-y-1.5">
            <Label htmlFor="name">Name</Label>
            <Input id="name" name="name" required minLength={2} maxLength={80} autoComplete="name" />
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="email">Email</Label>
          <Input id="email" name="email" type="email" required autoComplete="email" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete={creating ? "new-password" : "current-password"}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-critical">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy ? "One moment…" : creating ? "Create account" : "Sign in"}
        </Button>
      </form>
      <Button
        variant="link"
        className="mt-3 px-0"
        onClick={() => {
          setCreating(!creating);
          setError(null);
        }}
      >
        {creating ? "I already have an account" : "Create an account"}
      </Button>
    </main>
  );
}
