import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";

/** The signed-in person's id, for viewer-words.ts, or undefined while it loads. */
export function useViewerId(): string | undefined {
  return useQuery(currentUserQueryOptions()).data?.id;
}
