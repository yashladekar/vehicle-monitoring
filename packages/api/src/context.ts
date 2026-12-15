import type { Session } from "@vehicle-monitoring/auth";
import type { Database } from "@vehicle-monitoring/db";
import type { ApiScope } from "@vehicle-monitoring/voc-core/workspace";

/** Another application, acting for the one workspace its key belongs to. */
export type ApiKeyIdentity = {
  id: string;
  name: string;
  workspaceId: string;
  scopes: readonly ApiScope[];
};

export type Context = {
  session: Session | null;
  /** Set instead of a session when the request came in through the public API. */
  apiKey?: ApiKeyIdentity;
  db: Database;
  /** Browser tab that sent the request, so it can skip the events it caused itself. */
  origin?: string;
  /** Runs work that the caller should not wait for, such as calling webhooks. */
  afterResponse?: (task: () => Promise<unknown>) => void;
  /** Lets webhooks reach this machine and its network. For local development only. */
  allowPrivateWebhooks?: boolean;
  /** This account is always a SOC admin, so there is someone to give everyone else access. */
  socAdminUserId?: string;
  /** TomTom key for real traffic incidents. Without it they are simulated. */
  trafficApiKey?: string;
};
