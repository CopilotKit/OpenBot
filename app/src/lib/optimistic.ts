import {
  hashKey,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { expectRefresh, refreshWhenSettled } from "@/lib/refresh-after-writes";

/** One press drawn into one read: the change it makes to what the read holds. */
type Press = { readonly apply: (data: unknown) => unknown };

/**
 * One read as the server holds it with the presses still on their way drawn on it, as Replicache and
 * Linear's sync engine rebase pending changes on the server's state: what the read holds without
 * them (`base`: what it last held from the server, with every press the server has taken since),
 * each press still waiting for its answer, in the order pressed, and what the read was last given
 * (`drawn`).
 */
type Drawing = { base: unknown; drawn: unknown; presses: Press[] };

/** One press as drawn, kept by its write so a refusal or an answer can find it again. */
export type Drawn = { key: QueryKey; drawing: Drawing; press: Press };

/** Every read's drawing, by client and read, so two writes on one read share one. */
const drawings = new WeakMap<QueryClient, Map<string, Drawing>>();

function drawingsOf(queryClient: QueryClient): Map<string, Drawing> {
  let byKey = drawings.get(queryClient);
  if (!byKey) {
    byKey = new Map();
    drawings.set(queryClient, byKey);
  }
  return byKey;
}

/** `base` with every press in `presses` drawn on it, in the order pressed. */
function replayed(base: unknown, presses: Press[]): unknown {
  return presses.reduce(
    (data, press) => press.apply(data) ?? data,
    base as unknown,
  );
}

/** Put `data` in the read and keep what the cache stored (it shares what didn't change). */
function put(
  queryClient: QueryClient,
  drawing: Drawing,
  key: QueryKey,
  data: unknown,
) {
  queryClient.setQueryData(key, data);
  drawing.drawn = queryClient.getQueryData(key);
}

/** The drawing `drawn` belongs to, without its press. True when the press was still in it. */
function withoutPress({ drawing, press }: Drawn): boolean {
  const before = drawing.presses.length;
  drawing.presses = drawing.presses.filter((each) => each !== press);
  return drawing.presses.length < before;
}

/**
 * Draw one press into the read at `key`: `apply` gives the read with the press in it, or
 * `undefined` to leave that read alone. Nothing is drawn into a read that holds nothing yet.
 *
 * A press joins the presses already drawn into the read while their writes are out, so a refusal
 * can take back that press alone. With none out (`among` counts the writes on the read), or once the
 * read holds something else than what was last drawn (a read landed), it starts from what it holds.
 */
export function drawPress(
  queryClient: QueryClient,
  key: QueryKey,
  apply: (data: unknown) => unknown,
  among: QueryKey,
): Drawn | undefined {
  const now = queryClient.getQueryData(key);
  const next = now === undefined ? undefined : apply(now);
  if (next === undefined) return undefined;
  const byKey = drawingsOf(queryClient);
  const hash = hashKey(key);
  let drawing = byKey.get(hash);
  if (
    !drawing ||
    !Object.is(now, drawing.drawn) ||
    drawing.presses.length === 0 ||
    // This write is counted while its `onMutate` runs, so 1 means no other is out.
    queryClient.isMutating({ mutationKey: among }) <= 1
  ) {
    drawing = { base: now, drawn: now, presses: [] };
    byKey.set(hash, drawing);
  }
  const press: Press = { apply };
  drawing.presses.push(press);
  put(queryClient, drawing, key, next);
  return { key, drawing, press };
}

/**
 * The server refused a press: the read becomes what it holds without the presses still out, with
 * every one of them but this drawn again on it. A press made meanwhile keeps its value, whether its
 * answer came or not: a whole snapshot put back took it away too, and a refused second switch turned
 * the first back until the next read.
 *
 * When the read holds something else than what was last drawn, a read landed since: it is what the
 * server holds, which has no refused press in it, and it is left as it is.
 */
export function takeBackPress(queryClient: QueryClient, drawn: Drawn) {
  const { key, drawing } = drawn;
  withoutPress(drawn);
  if (Object.is(queryClient.getQueryData(key), drawing.drawn))
    put(queryClient, drawing, key, replayed(drawing.base, drawing.presses));
}

/** The server took a press: it stays drawn, and a refusal of another press keeps it. */
export function pressTaken(drawn: Drawn) {
  if (withoutPress(drawn))
    drawn.drawing.base =
      drawn.press.apply(drawn.drawing.base) ?? drawn.drawing.base;
}

/**
 * The server's answer to a write, the read as it now stands on the server, put in the read at
 * `key`, with the presses whose writes are still out drawn again on it. Put in alone, an answer to
 * one switch turned another pressed meanwhile back until that one's own answer came. `kept` is what
 * the write's `onMutate` returned: its own press is in the answer.
 */
export function drawAnswer(
  queryClient: QueryClient,
  key: QueryKey,
  answer: unknown,
  kept?: { drawn?: Drawn | Drawn[] },
) {
  const hash = hashKey(key);
  for (const drawn of [kept?.drawn ?? []].flat())
    if (hashKey(drawn.key) === hash) withoutPress(drawn);
  const drawing = drawingsOf(queryClient).get(hash);
  if (!drawing || !Object.is(queryClient.getQueryData(key), drawing.drawn)) {
    queryClient.setQueryData(key, answer);
    return;
  }
  drawing.base = answer;
  put(queryClient, drawing, key, replayed(answer, drawing.presses));
}

/**
 * A switch or a select that shows the pressed value from the frame it was pressed in, and goes back
 * with the server's reason when the server refuses: TanStack Query's optimistic update "via the
 * cache" (https://tanstack.com/query/v5/docs/framework/react/guides/optimistic-updates).
 *
 * Spread into a write's `mutationOptions`. Before the request leaves, any read of `queryKey` in
 * flight is cancelled (an older answer landing would take the pressed value back) and `apply` draws
 * the pressed value into it. A refusal takes back that press, and only it (`takeBackPress`). Once
 * the write is settled, either way, `refresh` (every query under `queryKey` when not given) is read
 * again behind the screen, and the write does not wait for it: what the server decided always
 * replaces the guess.
 *
 * Two presses in a row are two writes. The refetch waits for the last of them in flight
 * (`isMutating` on `among`, as TkDodo's "Concurrent Optimistic Updates in React Query" has it,
 * https://tkdodo.eu/blog/concurrent-optimistic-updates-in-react-query): read after the first, it
 * would draw the first answer over the second press; a refusal among them waits too. One press
 * alone is read again as it settles. A press that settles within a moment of the one before is
 * read with the rest of that run, after the last (lib/refresh-after-writes.ts), so presses one after
 * another read each list twice however many there are, and the server's hint for each press is
 * answered by those reads. A refusal of one of them puts back only what it pressed, and the other
 * keeps its value.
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
      expectRefresh(queryClient, among, refresh);
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData<Data>(queryKey);
      const drawn = drawPress(
        queryClient,
        queryKey,
        (data) => apply(data as Data, variables),
        among,
      );
      return { before, drawn };
    },
    onError: (
      _error: Error,
      _variables: Variables,
      kept: { before: Data | undefined; drawn?: Drawn } | undefined,
    ) => {
      if (kept?.drawn) takeBackPress(queryClient, kept.drawn);
    },
    onSettled: (
      _data?: unknown,
      error?: Error | null,
      _variables?: Variables,
      kept?: { drawn?: Drawn },
    ) => {
      if (kept?.drawn && !error) pressTaken(kept.drawn);
      refreshWhenSettled(queryClient, among, refresh, Boolean(error));
    },
  };
}
