import { QueryCache, QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { AppRouter } from "@vehicle-monitoring/api/routers/index";
import { createAuthClient } from "better-auth/react";

// Every request is made in the browser, so a relative API address resolves against the page. The
// fallback only lets the clients be created while the server renders the empty shell.
const apiUrl = new URL(
  process.env.NEXT_PUBLIC_SERVER_URL!,
  typeof window === "undefined" ? "http://localhost:3000" : window.location.origin,
)
  .toString()
  .replace(/\/$/, "");

export const authClient = createAuthClient({ baseURL: `${apiUrl}/auth` });
export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();
export type Outputs = inferRouterOutputs<AppRouter>["soc"];
export type Alert = Outputs["alerts"]["alerts"][number];

export const errorCode = (error: unknown): string | undefined =>
  error instanceof TRPCClientError ? (error.data as { code?: string } | null)?.code : undefined;

/** The API's own wording when it answered, otherwise a plain description of the outage. */
export const errorText = (error: unknown) =>
  errorCode(error) && errorCode(error) !== "INTERNAL_SERVER_ERROR" && error instanceof Error
    ? error.message
    : "The server could not be reached. Try again in a moment.";

const isMe = (key: readonly unknown[]) => Array.isArray(key[0]) && key[0].join(".") === "soc.me";

export function makeQueryClient() {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        // Access can be withdrawn while someone is working, so check it again.
        const code = errorCode(error);
        if ((code === "UNAUTHORIZED" || code === "FORBIDDEN") && !isMe(query.queryKey))
          void client.invalidateQueries({ predicate: (q) => isMe(q.queryKey) });
      },
    }),
    defaultOptions: {
      queries: { retry: (failures, error) => !errorCode(error) && failures < 2 },
    },
  });
  return client;
}

export const makeTRPCClient = () =>
  createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: `${apiUrl}/trpc`,
        fetch: (url, options) => fetch(url, { ...options, credentials: "include" }),
      }),
    ],
  });
