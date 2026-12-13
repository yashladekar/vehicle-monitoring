"use client";

import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@vehicle-monitoring/ui/components/sonner";
import { useState } from "react";

import { makeQueryClient, makeTRPCClient, TRPCProvider } from "@/lib/api";

import { ThemeProvider } from "./theme-provider";

export default function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(makeQueryClient);
  const [trpcClient] = useState(makeTRPCClient);
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem
      disableTransitionOnChange
      storageKey="soc-theme"
    >
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          {children}
        </TRPCProvider>
      </QueryClientProvider>
      <Toaster richColors position="top-center" />
    </ThemeProvider>
  );
}
