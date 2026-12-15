import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useTRPC } from "@/utils/trpc";

/** Loads everything about workspaces again after a change, and says so when one fails. */
export function useSettled() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return {
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.workspace.pathKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.integration.pathKey() }),
      ]);
    },
    onError: (error: { message: string }) => void toast.error(error.message),
  };
}
