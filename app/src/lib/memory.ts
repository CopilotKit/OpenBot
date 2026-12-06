import {
  type InfiniteData,
  infiniteQueryOptions,
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  createMemory as createMemoryOperation,
  createMemorySource,
  deleteMemory as deleteMemoryOperation,
  deleteMemorySource,
  listMemories,
  listMemorySources,
  listMemorySourceTools,
  syncMemorySource,
  updateMemory as updateMemoryOperation,
  updateMemorySource,
} from "@/lib/api/generated/memory/memory";
import type {
  MemorySource as ApiMemorySource,
  MemorySourceTool as ApiMemorySourceTool,
  CreateMemorySourceRequest,
  Memory,
  UpdateMemoryRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { hinted } from "@/lib/live/hinted";
import { everyPage } from "@/lib/routines/queries";

/** Memory is always the signed-in person's own: the API addresses them as `me`. */
const ME = "me";

/**
 * One fact the person's Bots remember about them, as the API answers it. `formedBy` says who formed
 * it; `intelligence` is one held by CopilotKit Intelligence for this person, formed outside OpenBot.
 */
export type MemoryRecord = Memory;
/** One app action a Bot reads facts in from: the API's `MemorySource`, with the Bot as `botId`. */
export type MemorySource = ApiMemorySource;
/** One of a Bot's read actions it could read facts in from. */
export type MemorySourceTool = ApiMemorySourceTool;

export const memoryKeys = {
  all: ["memory"] as const,
  sources: ["memory", "sources"] as const,
  available: (id: string) => ["memory", "available", id] as const,
  /** The Memory page's list, a page at a time, for what was typed in its search ("" for none). */
  pages: (search: string) => ["memory", "pages", search] as const,
};

/** How many memories the Memory page reads at a time. */
export const MEMORY_PAGE = 50;

/** The longest search the server takes (the spec's `search`, maxLength 200). */
export const MEMORY_SEARCH_MAX = 200;

/** One page of the Memory page's list, as the server answers it. */
export type MemoryPage = {
  memories: MemoryRecord[];
  nextCursor: string | null;
};

/**
 * The Memory page's list, a page at a time: the first page as soon as it is read, and the next when
 * the page asks for it (`fetchNextPage`). With `search`, only the memories holding it, found by the
 * server among all of them, not just the ones already read. A page can come back with none and still
 * have more after it; only a null cursor ends the list. A cursor the server hands back unchanged ends
 * it too, so a server that never moves on can't keep the page reading.
 *
 * Read again on the server's word that memory changed (`hinted`), every page read so far, so a
 * memory forgotten, edited or paused anywhere shows here as it now is.
 */
export const memoryPagesQueryOptions = (search = "") =>
  infiniteQueryOptions({
    queryKey: memoryKeys.pages(search),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<MemoryPage> => {
      const page = await listMemories(
        organizationId(),
        ME,
        {
          limit: MEMORY_PAGE,
          ...(search ? { search } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal, fallback: "Could not load memory" },
      );
      return { memories: page.memories, nextCursor: page.nextCursor };
    },
    getNextPageParam: (page: MemoryPage, _pages, pageParam: string) =>
      page.nextCursor && page.nextCursor !== pageParam
        ? page.nextCursor
        : undefined,
    ...hinted("memory"),
  });

/**
 * Every memory the person's Bots hold about them, read to the end of the list. For a reader that
 * needs one memory wherever it is in the list (a memory card in a conversation). The Memory page
 * reads a page at a time (`memoryPagesQueryOptions`).
 */
export const memoriesQueryOptions = () =>
  queryOptions({
    queryKey: memoryKeys.all,
    queryFn: ({ signal }): Promise<MemoryRecord[]> =>
      everyPage(async (params) => {
        const page = await listMemories(organizationId(), ME, params, {
          signal,
          fallback: "Could not load memory",
        });
        return { items: page.memories, nextCursor: page.nextCursor };
      }),
    // Read again when the server says the person's memory changed (`memory`), not on a timer.
    ...hinted("memory"),
  });

/** Every source the person's Bots read facts in from. */
export const memorySourcesQueryOptions = () =>
  queryOptions({
    queryKey: memoryKeys.sources,
    queryFn: ({ signal }): Promise<MemorySource[]> =>
      everyPage(async (params) => {
        const page = await listMemorySources(organizationId(), ME, params, {
          signal,
          fallback: "Could not load memory sources",
        });
        return { items: page.sources, nextCursor: page.nextCursor };
      }),
    // A source's read moving on (synced, failed) is announced as a `memory` change: read again then,
    // not every fifteen seconds.
    ...hinted("memory"),
  });

/** The read actions one Bot could read facts in from. */
export const availableMemorySourcesQueryOptions = (botId: string) =>
  queryOptions({
    queryKey: memoryKeys.available(botId),
    enabled: !!botId,
    queryFn: ({ signal }): Promise<MemorySourceTool[]> =>
      everyPage(async (params) => {
        const page = await listMemorySourceTools(
          organizationId(),
          botId,
          params,
          { signal, fallback: "Could not load connected app actions" },
        );
        return { items: page.tools, nextCursor: page.nextCursor };
      }),
  });

export const createMemory = (content: string) =>
  createMemoryOperation(
    organizationId(),
    ME,
    { content },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Could not remember this fact" },
  );

export type MemoryChange = Pick<
  UpdateMemoryRequest,
  "content" | "enabled" | "reviewState"
>;

export const updateMemory = (id: string, input: MemoryChange) =>
  updateMemoryOperation(
    organizationId(),
    ME,
    id,
    input,
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Could not update memory" },
  );

export const deleteMemory = (id: string) =>
  deleteMemoryOperation(
    organizationId(),
    ME,
    id,
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Could not forget this memory" },
  );

/** Start reading one of a Bot's connected apps' actions as a memory source, and read it once now. */
export const addMemorySource = (input: CreateMemorySourceRequest) =>
  createMemorySource(
    organizationId(),
    ME,
    input,
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Could not add this source" },
  );

const SOURCE_FALLBACK = "Could not change this source";

/** Sync, remove, turn on or turn off one memory source. */
export async function memorySourceAction(
  id: string,
  action: "sync" | "remove" | "enable" | "disable",
): Promise<void> {
  const headers = { "Idempotency-Key": idempotencyKey() };
  const options = { fallback: SOURCE_FALLBACK };
  if (action === "sync")
    await syncMemorySource(organizationId(), ME, id, headers, options);
  else if (action === "remove")
    await deleteMemorySource(organizationId(), ME, id, headers, options);
  else
    await updateMemorySource(
      organizationId(),
      ME,
      id,
      { enabled: action === "enable" },
      headers,
      options,
    );
}

const settleMemory = (queryClient: QueryClient) => () =>
  queryClient.invalidateQueries({ queryKey: memoryKeys.all });

export const createMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: createMemory,
    onSettled: settleMemory(queryClient),
  });
export const updateMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, input }: { id: string; input: MemoryChange }) =>
      updateMemory(id, input),
    onSettled: settleMemory(queryClient),
  });
/**
 * Take a forgotten memory off every list already read, at once: each page of the Memory page's
 * list, under any search, and the whole list. The read after the write (`settleMemory`) is what the
 * list then is, the page boundaries included; this only stops the row lingering until then.
 */
function dropFromLists(queryClient: QueryClient, id: string) {
  queryClient.setQueriesData<InfiniteData<MemoryPage, string>>(
    { queryKey: ["memory", "pages"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          memories: page.memories.filter((memory) => memory.id !== id),
        })),
      },
  );
  queryClient.setQueryData<MemoryRecord[]>(memoryKeys.all, (all) =>
    all?.filter((memory) => memory.id !== id),
  );
}

export const deleteMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: deleteMemory,
    onMutate: async (id: string) => {
      // A read already on its way would put the row back; the read after the write replaces it.
      await queryClient.cancelQueries({ queryKey: memoryKeys.all });
      dropFromLists(queryClient, id);
    },
    onSettled: settleMemory(queryClient),
  });

/** Opt a Bot in to reading one of its connected apps' actions as a memory source. */
export const addMemorySourceMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: addMemorySource,
    onSuccess: settleMemory(queryClient),
  });

/** Sync, remove, enable or disable one memory source. */
export const memorySourceActionMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      sourceId,
      name,
    }: {
      sourceId: string;
      name: "sync" | "remove" | "enable" | "disable";
    }) => memorySourceAction(sourceId, name),
    onSuccess: settleMemory(queryClient),
  });
