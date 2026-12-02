import type { ApiRequestOptions } from "./request";

/**
 * READ AGAIN FOR THE PRICE OF A 304. An answer that comes with an ETag is kept here with it, and the
 * next read of the same page names it in If-None-Match: while the page is unchanged the server
 * answers 304 with no body, and the kept answer stands. Asked by the app itself, not left to the
 * browser's cache, which OpenBot Desktop's relay and a `no-store` answer from an older server both
 * leave out.
 *
 * Kept per page, under a key that names the organization and everything the request asked; a page
 * whose answer carries no ETag (an older server) is not kept, and every read of it is whole.
 */
const held = new Map<string, { etag: string; body: unknown }>();

/** The most pages kept: a page per Bot drawn and a few lists, with room to spare. */
const MOST_KEPT = 200;

export async function revalidated<T>(
  key: string,
  read: (options: Pick<ApiRequestOptions, "kept" | "onResponse">) => Promise<T>,
): Promise<T> {
  const kept = held.get(key);
  let etag: string | null = null;
  const body = await read({
    ...(kept ? { kept } : {}),
    onResponse: (response) => {
      etag = response.headers.get("ETag");
    },
  });
  held.delete(key);
  if (etag) {
    held.set(key, { etag, body });
    // The oldest kept page goes first: a Map keeps the order pages were set in.
    if (held.size > MOST_KEPT) {
      const oldest = held.keys().next().value;
      if (oldest !== undefined) held.delete(oldest);
    }
  }
  return body;
}
