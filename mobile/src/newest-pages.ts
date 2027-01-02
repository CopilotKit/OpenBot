/**
 * A long list a screen shows newest first, a page at a time: the newest page as it opens, and the older pages only as
 * the person asks for them. Message history in a conversation works this way (./message-pages.ts); this is the same
 * for the other lists that only grow: a Bot's chats, the Chats tab, memory.
 *
 * What says the list changed (an event on the socket, coming back to the screen) reads the newest page again, and only
 * that: the older pages the person already scrolled through stay as they were read. An item the newest page held and
 * no longer does was pushed down onto them by newer items, and stays where it was. The person's own change is written
 * into what is held (`patch`) rather than read again. A pull reads it all from the start.
 *
 * It is held in the phone's one query cache (./query-client.ts) under the list's key, so the socket's `readAgain`
 * finds it. It imports nothing the phone has to run, so it can be tested without one.
 */
import {
  type QueryClient,
  type QueryKey,
  QueryObserver,
} from "@tanstack/react-query";
import {
  inFront,
  type LoadPages,
  nextCursorOf,
  PAGE_SIZE,
  type Page,
  pushedDown,
} from "./load-pages";
import { pressSaid } from "./unsent";

export type NewestLoad<T> = LoadPages<T> & {
  /** What tells two items apart, across pages read at different times. */
  idOf: (item: T) => string;
  /** How long the newest page is shown as it is when a screen opens on it; ./query-client.ts says the usual. */
  staleTime?: number;
};

/** What a screen shows of the list. */
export type NewestView<T> = {
  /** Every item read so far, newest first; undefined until the newest page is read. */
  items?: T[];
  /** The last read's failure in the server's words, until a read succeeds. */
  error?: string;
  /** True while the newest page is read. */
  pending: boolean;
  /** Whether there are older items to ask for. */
  more: boolean;
  /** True while an older page is read. */
  loadingMore: boolean;
};

const failure = (error: unknown) =>
  pressSaid(error, "Could not load this screen.");

/** The lists a screen shows now, so an item gone from OpenBot can be taken out of every one ({@link takeOut}). */
const showing = new Set<NewestPages<unknown>>();

/**
 * Take the item `id` out of every list shown now whose key starts with `prefix`: a deleted conversation. Otherwise one
 * the newest page no longer has would be kept as pushed down.
 */
export function takeOut(prefix: QueryKey, id: string): void {
  patchShowing(prefix, (items, idOf) =>
    items.filter((item) => idOf(item) !== id),
  );
}

/**
 * Change the items of every list shown now whose key starts with `prefix`, the older pages read by hand included
 * (`patch`): what the person did that the server says nothing about on the socket, such as reading a conversation.
 */
export function patchShowing(
  prefix: QueryKey,
  change: (
    items: readonly unknown[],
    idOf: (item: unknown) => string,
  ) => unknown[],
): void {
  for (const list of showing)
    if (list.under(prefix)) list.patch((items) => change(items, list.idOf));
}

export class NewestPages<T> {
  private readonly observer: QueryObserver<
    Page<T>,
    Error,
    Page<T>,
    Page<T>,
    QueryKey
  >;
  private readonly listeners = new Set<() => void>();
  private stopObserving?: () => void;
  /** The newest page's items as last read or written, to tell what was pushed down by the next read. */
  private shown?: readonly T[];
  /** The older items, read a page at a time, oldest last. */
  private older: T[] = [];
  /** Whether an older page has been read: then the next one comes after `cursor`, not after the newest page. */
  private started = false;
  private cursor?: string;
  private read: string[] = [];
  private loadingMore = false;
  private moreError?: string;
  private view: NewestView<T>;

  constructor(
    private readonly client: QueryClient,
    private readonly load: NewestLoad<T>,
    enabled = true,
  ) {
    this.observer = new QueryObserver(client, this.options(enabled));
    this.view = this.compute();
  }

  private get size() {
    return this.load.pageSize ?? PAGE_SIZE;
  }

  private options(enabled: boolean) {
    return {
      queryKey: this.load.queryKey,
      queryFn: () => this.load.readPage({ limit: this.size }),
      enabled,
      ...(this.load.staleTime !== undefined
        ? { staleTime: this.load.staleTime }
        : {}),
    };
  }

  /** Turned off, nothing is read; turned on, the newest page is read as a screen opening on it would. */
  setEnabled(enabled: boolean): void {
    this.observer.setOptions(this.options(enabled));
  }

  /** Whether this list's key starts with `prefix`. */
  under(prefix: QueryKey): boolean {
    return prefix.every(
      (part, index) =>
        JSON.stringify(part) === JSON.stringify(this.load.queryKey[index]),
    );
  }

  idOf = (item: T): string => this.load.idOf(item);

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (!this.stopObserving) {
      this.stopObserving = this.observer.subscribe(() => this.onNewest());
      showing.add(this as NewestPages<unknown>);
    }
    this.onNewest();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stopObserving?.();
        this.stopObserving = undefined;
        showing.delete(this as NewestPages<unknown>);
      }
    };
  };

  getSnapshot = (): NewestView<T> => this.view;

  /** The next older page, after what is shown. Nothing while one is on its way, or at the end. */
  loadMore = async (): Promise<void> => {
    if (this.loadingMore) return;
    const newest = this.observer.getCurrentResult().data;
    const cursor = this.started
      ? this.cursor
      : newest
        ? nextCursorOf(newest, [])
        : undefined;
    if (!cursor || this.read.includes(cursor)) return;
    this.loadingMore = true;
    this.moreError = undefined;
    this.emit();
    try {
      const page = await this.load.readPage({ limit: this.size, cursor });
      this.read.push(cursor);
      this.started = true;
      // Behind what is held: an item already held (pushed down onto this page meanwhile) shows once.
      this.older = inFront(this.older, page.items, this.load.idOf);
      this.cursor = nextCursorOf(page, this.read);
    } catch (error) {
      this.moreError = failure(error);
    } finally {
      this.loadingMore = false;
      this.emit();
    }
  };

  /** The newest page read again, as an event reads it: the older pages stay. */
  readNewest = async (): Promise<void> => {
    await this.observer.refetch();
  };

  /** Everything from the start: the newest page read again, and the older pages forgotten. */
  refresh = async (): Promise<void> => {
    this.forgetOlder();
    this.emit();
    await this.observer.refetch();
  };

  /**
   * The person's own change, written into what is held instead of read again: `change` takes the items of a page and
   * gives them back changed (one replaced, one taken out, one put in front).
   */
  patch = (change: (items: readonly T[]) => T[]): void => {
    this.older = change(this.older);
    const newest = this.client.getQueryData<Page<T>>(this.load.queryKey);
    if (newest) {
      const items = change(newest.items);
      this.shown = items;
      this.client.setQueryData<Page<T>>(this.load.queryKey, {
        ...newest,
        items,
      });
    }
    this.emit();
  };

  private forgetOlder() {
    this.older = [];
    this.started = false;
    this.cursor = undefined;
    this.read = [];
    this.moreError = undefined;
    this.shown = undefined;
  }

  private onNewest() {
    const newest = this.observer.getCurrentResult().data;
    if (!newest) {
      // Dropped from the cache (the person works in another organization now): nothing held is to be shown.
      if (this.shown) this.forgetOlder();
    } else if (newest.items !== this.shown) {
      if (this.shown && this.started)
        this.older = inFront(
          pushedDown(this.shown, newest.items, this.load.idOf),
          this.older,
          this.load.idOf,
        );
      this.shown = newest.items;
    }
    this.emit();
  }

  private compute(): NewestView<T> {
    const result = this.observer.getCurrentResult();
    const newest = result.data;
    return {
      items: newest
        ? inFront(newest.items, this.older, this.load.idOf)
        : undefined,
      error: result.error ? failure(result.error) : this.moreError,
      pending: result.isFetching,
      more: this.started
        ? Boolean(this.cursor)
        : Boolean(newest && nextCursorOf(newest, [])),
      loadingMore: this.loadingMore,
    };
  }

  private emit() {
    this.view = this.compute();
    for (const listener of this.listeners) listener();
  }
}
