import {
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
import { inBackground } from "@/lib/in-background";
import { hinted } from "@/lib/live/hinted";
import { optimistically } from "@/lib/optimistic";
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
};

/** Every memory the person's Bots hold about them, read to the end of the list. */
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

/** Everything about memory, read again behind the screen: the write does not wait for it. */
const refreshMemory = (queryClient: QueryClient) =>
  inBackground(queryClient.invalidateQueries({ queryKey: memoryKeys.all }));

/** One memory as the server answered it, in its place in the list, or added at the end. */
const withMemory = (queryClient: QueryClient, memory: MemoryRecord) =>
  queryClient.setQueryData<MemoryRecord[]>(memoryKeys.all, (memories) =>
    memories?.some((entry) => entry.id === memory.id)
      ? memories.map((entry) => (entry.id === memory.id ? memory : entry))
      : memories && [...memories, memory],
  );

/** The new fact in the list from the server's answer, so the dialog closes on it. */
export const createMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: createMemory,
    onSuccess: (memory) => withMemory(queryClient, memory),
    onSettled: () => refreshMemory(queryClient),
  });

/**
 * Change a memory. Whether Bots use it is a switch, drawn in its new place from the frame it is
 * pressed in and put back with the server's reason when refused (`optimistically`). New words and a
 * confirmation are drawn from the server's answer, when it has saved them.
 */
export const updateMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, input }: { id: string; input: MemoryChange }) =>
      updateMemory(id, input),
    ...optimistically<{ id: string; input: MemoryChange }, MemoryRecord[]>(
      queryClient,
      {
        mutationKey: [...memoryKeys.all, "write"],
        queryKey: memoryKeys.all,
        apply: (memories, { id, input: { enabled } }) =>
          enabled === undefined
            ? memories
            : memories.map((memory) =>
                memory.id === id ? { ...memory, enabled } : memory,
              ),
      },
    ),
    onSuccess: (memory) => withMemory(queryClient, memory),
  });

/**
 * Forget a memory. It leaves the list once the server has forgotten it: until then Bots still use
 * it, so its row stays.
 */
export const deleteMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: deleteMemory,
    onSuccess: (_answer, id) =>
      queryClient.setQueryData<MemoryRecord[]>(memoryKeys.all, (memories) =>
        memories?.filter((memory) => memory.id !== id),
      ),
    onSettled: () => refreshMemory(queryClient),
  });

/** One source as the server answered it, in its place in the list, or added at the end. */
const withSource = (queryClient: QueryClient, source: MemorySource) =>
  queryClient.setQueryData<MemorySource[]>(memoryKeys.sources, (sources) =>
    sources?.some((entry) => entry.id === source.id)
      ? sources.map((entry) => (entry.id === source.id ? source : entry))
      : sources && [...sources, source],
  );

/**
 * Opt a Bot in to reading one of its connected apps' actions as a memory source. The answer is the
 * source after its first read, which goes into the list so the dialog closes on it.
 */
export const addMemorySourceMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: addMemorySource,
    onSuccess: (sync) => {
      withSource(queryClient, sync.source);
      refreshMemory(queryClient);
    },
  });

type SourceAction = {
  sourceId: string;
  name: "sync" | "remove" | "enable" | "disable";
};

/**
 * Sync, remove, enable or disable one memory source. Turning one on or off is a switch, drawn in its
 * new place at once (`optimistically`); a removed source leaves the list once the server has removed
 * it, and a sync's facts arrive with the read that follows it.
 */
export const memorySourceActionMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ sourceId, name }: SourceAction) =>
      memorySourceAction(sourceId, name),
    ...optimistically<SourceAction, MemorySource[]>(queryClient, {
      mutationKey: [...memoryKeys.sources, "write"],
      queryKey: memoryKeys.sources,
      apply: (sources, { sourceId, name }) =>
        name === "enable" || name === "disable"
          ? sources.map((source) =>
              source.id === sourceId
                ? { ...source, enabled: name === "enable" }
                : source,
            )
          : sources,
      refresh: [memoryKeys.all],
    }),
    onSuccess: (_answer, { sourceId, name }) => {
      if (name === "remove")
        queryClient.setQueryData<MemorySource[]>(
          memoryKeys.sources,
          (sources) => sources?.filter((source) => source.id !== sourceId),
        );
    },
  });
