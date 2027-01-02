/**
 * Written by scripts/generate-mobile-shared.ts from shared/open-requests-read.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * READING WHAT WAITS ON THE PERSON, EVERY PAGE, WITHOUT DROPPING WHAT WAS READ: the one way the web app's dock and
 * Inbox and OpenBot Mobile's dock, Inbox and lists (a word-for-word copy, scripts/generate-mobile-shared.ts) read
 * the person's open requests.
 *
 * The list comes a page at a time. A page after the first that fails (the connection dropped, the server busy) used
 * to fail the whole read, so the requests on the pages already read never reached the screen, and the dock kept only
 * what an earlier read had found whole. Now what was read is kept: added to the requests already known, each by its
 * id, the freshest version of each winning, and the read says it is not complete, so the screen says some may be
 * missing and offers Retry, which reads again from the first page. A first page that fails, or a read called off,
 * still fails, as before: nothing was read, and what was known stays where it was.
 */

/** What a request needs for this: its id, and the version it is at (raised by every change). */
export type Versioned = { readonly id: string; readonly version: number };

/** One page of the list, as listRequests answers it. */
export type RequestsPage<Request> = {
  readonly requests: readonly Request[];
  readonly nextCursor?: string | null | undefined;
};

/**
 * What a read of every page gives: the open requests, as the server orders them (newest raised first), and whether
 * every page was read. Not complete: a later page failed, and requests known from before stand in for it.
 */
export type OpenRequests<Request> = {
  readonly requests: readonly Request[];
  readonly complete: boolean;
};

/**
 * The requests a read gives, with those already known: a complete read is the whole list, as the server has it now;
 * a read that stopped short is what it read, in its order, with every known request it didn't reach after it. A
 * request in both is the one at the higher version; at the same version, the one just read.
 */
export function withKnown<Request extends Versioned>(
  read: readonly Request[],
  complete: boolean,
  known: readonly Request[] | undefined,
): Request[] {
  if (complete || !known?.length) return [...read];
  const knownById = new Map(known.map((request) => [request.id, request]));
  const readIds = new Set(read.map((request) => request.id));
  const freshest = read.map((request) => {
    const before = knownById.get(request.id);
    return before && before.version > request.version ? before : request;
  });
  return [...freshest, ...known.filter((request) => !readIds.has(request.id))];
}

/**
 * Read every page of the person's open requests, keeping what was read when a later page fails (see above).
 * `readPage` reads one page from a cursor (none for the first); `known` is what the screen holds now, if anything;
 * `signal` is the read's own, so a read called off is never taken for one that stopped short.
 */
export async function readOpenRequests<Request extends Versioned>(
  readPage: (cursor: string | undefined) => Promise<RequestsPage<Request>>,
  known?: OpenRequests<Request> | undefined,
  signal?: AbortSignal,
): Promise<OpenRequests<Request>> {
  const read: Request[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let complete = true;
  do {
    let page: RequestsPage<Request>;
    try {
      page = await readPage(cursor);
    } catch (error) {
      // Nothing read yet, or the read was called off: a failure, with what was known kept where it is.
      if (cursor === undefined || signal?.aborted) throw error;
      complete = false;
      break;
    }
    read.push(...page.requests);
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  return {
    requests: withKnown(read, complete, known?.requests),
    complete,
  };
}
