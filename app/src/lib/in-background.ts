/**
 * Read again, behind the screen, what a write changed, without making the write wait for it.
 *
 * TanStack Query waits for a promise a mutation's `onSuccess` or `onSettled` returns before the
 * mutation is done ("awaited Promises", https://tkdodo.eu/blog/mastering-mutations-in-react-query;
 * https://tanstack.com/query/v5/docs/framework/react/guides/invalidations-from-mutations). A factory
 * that returned `invalidateQueries` from them held every press until every list under that key had
 * been read again: the server's answer, then a second round trip, before a sheet could close, a page
 * could open or a button could stop saying "Saving…". Creating a Bot waited on the whole roster,
 * page by page.
 *
 * A write whose answer says what changed puts that answer in the cache first (`setQueryData`), so the
 * next screen draws it at once, and passes the refetch here. The refetch still runs, at once, and
 * corrects anything the answer did not say. A write that answers nothing a screen can draw, and whose
 * screen shows the pressed value only while the write is pending (TanStack's "via the UI" optimistic
 * update), keeps returning its refetch, so that value is not taken back before the new one arrives.
 *
 * `invalidateQueries` resolves rather than rejects when a refetch fails (its `throwOnError` is off),
 * and the query that failed shows its own error, so nothing is lost by not waiting.
 */
export function inBackground(...refreshes: Promise<unknown>[]): void {
  for (const refresh of refreshes) void refresh;
}
