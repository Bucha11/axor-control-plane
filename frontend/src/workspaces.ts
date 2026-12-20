// Moving the same sign-in to another workspace the person belongs to
// (identity /v1/switch): no password again, and everything on screen read again.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { switchWorkspace } from "./api";

export function useSwitchWorkspace(onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orgId: string) => switchWorkspace(orgId),
    onSuccess: () => {
      // everything on screen was the other workspace's: read it all again
      void qc.resetQueries();
      onDone?.();
    },
  });
}
