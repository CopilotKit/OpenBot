import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { inBackground } from "@/lib/in-background";

/**
 * A switch or a select that shows the pressed value from the frame it was pressed in, and goes back
 * with the server's reason when the server refuses: TanStack Query's optimistic update "via the
 * cache" (https://tanstack.com/query/v5/docs/framework/react/guides/optimistic-updates).
 *
 * Spread into a write's `mutationOptions`. Before the request leaves, any read of `queryKey` in
 * flight is cancelled (an older answer landing would take the pressed value back), what the cache
 * held is kept, and `apply` draws the pressed value into it. A refusal puts back what was kept. Once
 * the write is settled, either way, `refresh` (every query under `queryKey` when not given) is read
 * again behind the screen, and the write does not wait for it: what the server decided always
 * replaces the guess.
 *
 * Two presses in a row are two writes in flight. The refetch waits for the last of them
 * (`isMutating` on the write's own `mutationKey`, as TkDodo's "Concurrent Optimistic Updates in
 * React Query" has it, https://tkdodo.eu/blog/concurrent-optimistic-updates-in-react-query): read
 * after the first, it would draw the first answer over the second press.
 *
 * Only for a value whose new state is the pressed state. A write whose outcome the server decides
 * (an approval, a sign-in) shows pending and then the server's answer, never a guess.
 */
export function optimistically<Variables, Data>(
  queryClient: QueryClient,
  {
    mutationKey,
    queryKey,
    apply,
    refresh = [queryKey],
    among = mutationKey,
  }: {
    /** The write's own key. */
    mutationKey: QueryKey;
    /**
     * The key every write that changes the same read starts with, so the refetch waits for all of
     * them. The write's own key when not given.
     */
    among?: QueryKey;
    /** The read the control is drawn from. */
    queryKey: QueryKey;
    /** That read's answer with the pressed value in it. */
    apply: (data: Data, variables: Variables) => Data;
    /** What to read again once the write is settled. */
    refresh?: QueryKey[];
  },
) {
  return {
    mutationKey,
    onMutate: async (variables: Variables) => {
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData<Data>(queryKey);
      if (before !== undefined)
        queryClient.setQueryData<Data>(queryKey, apply(before, variables));
      return { before };
    },
    onError: (
      _error: Error,
      _variables: Variables,
      kept: { before: Data | undefined } | undefined,
    ) => {
      if (kept?.before !== undefined)
        queryClient.setQueryData<Data>(queryKey, kept.before);
    },
    onSettled: () => {
      // This write is still counted while it settles, so 1 means no other is in flight.
      if (queryClient.isMutating({ mutationKey: among }) === 1)
        inBackground(
          ...refresh.map((key) =>
            queryClient.invalidateQueries({ queryKey: key }),
          ),
        );
    },
  };
}
