/**
 * A read of a thread's messages as Intelligence answers it (`GET /api/threads/:id/messages`): the
 * whole history, or with `limit` the newest that many, with `before` those before a message, with
 * `after` those after one, saying what it found and what it left (`page`).
 */
export function storedPage(
  all: readonly Record<string, unknown>[],
  query: URLSearchParams,
): Record<string, unknown> {
  const limitText = query.get("limit");
  const limit = limitText === null ? undefined : Number(limitText);
  const after = query.get("after");
  const before = query.get("before");
  const at = (id: string) => all.findIndex((message) => message.id === id);
  const paging = limit !== undefined || before !== null;
  if (after !== null) {
    const found = at(after);
    // Not there: what the read would answer without it (the newest `limit`, when it gave one).
    if (found === -1)
      return {
        ...storedPage(all, withoutAfter(query)),
        after: { messageId: after, found: false },
      };
    const following = all.slice(found + 1);
    const truncated = limit !== undefined && following.length > limit;
    const messages = truncated ? following.slice(-limit) : following;
    return {
      messages,
      after: { messageId: after, found: true },
      ...(paging
        ? {
            page: {
              hasOlder: found + 1 + (following.length - messages.length) > 0,
              olderThan: (messages[0]?.id as string | undefined) ?? null,
              ...(truncated ? { truncated: true } : {}),
            },
          }
        : {}),
    };
  }
  if (!paging) return { messages: all };
  let older = [...all];
  const said: Record<string, unknown> = {};
  if (before !== null) {
    const found = at(before);
    said.before = { messageId: before, found: found !== -1 };
    if (found !== -1) older = all.slice(0, found);
  }
  const messages =
    limit === undefined
      ? older
      : older.slice(Math.max(0, older.length - limit));
  return {
    messages,
    ...said,
    page: {
      hasOlder: older.length > messages.length,
      olderThan: (messages[0]?.id as string | undefined) ?? null,
    },
  };
}

function withoutAfter(query: URLSearchParams): URLSearchParams {
  const rest = new URLSearchParams(query);
  rest.delete("after");
  return rest;
}
