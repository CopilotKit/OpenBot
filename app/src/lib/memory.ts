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
  importMemories as importMemoriesOperation,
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
  ImportMemoriesRequest,
  Memory,
  MemoryImport,
  UpdateMemoryRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { hinted } from "@/lib/live/hinted";
import { optimistically } from "@/lib/optimistic";
import {
  changedList,
  inEveryList,
  optimisticallyAcross,
} from "@/lib/optimistic-lists";
import { everyPage } from "@/lib/routines/queries";
import { settingsKeys } from "@/lib/settings/queries";

/** Memory is always the signed-in person's own: the API addresses them as `me`. */
const ME = "me";

/**
 * One fact the person's Bots remember about them, as the API answers it. `formedBy` says who formed
 * it; `intelligence` is one held by CopilotKit Intelligence for this person, formed outside OpenBot.
 */
export type MemoryRecord = Memory;
/**
 * The facts one Bot holds of its own, as that Bot's Memory page lists them: formed for that Bot, on,
 * and not waiting for the person to confirm. One rule, so Every Bot → Memory's By Bot count and the
 * Bot's own page never disagree.
 */
export function botOwnFacts(
  memories: readonly MemoryRecord[],
  botId: string,
): MemoryRecord[] {
  return memories.filter(
    (memory) =>
      memory.enabled &&
      memory.reviewState !== "unreviewed" &&
      memory.formedByBotId === botId,
  );
}

/**
 * The assistant a memory was brought over from (ChatGPT, Claude, Gemini, Grok), or null for one that
 * wasn't. An import keeps every memory as "Imported from <assistant>", with the assistant as its app
 * (the backend's imports/apply-memories.ts), whether it is the person's or one Bot's own. One Bot's
 * own (a Claude project's, a Grok Bot's) is `formedBy: "bot"` only so that just that Bot uses it:
 * the Bot formed none of it.
 */
export function importedFrom(
  memory: Pick<MemoryRecord, "provenance" | "sourceApp">,
): string | null {
  return memory.sourceApp &&
    memory.provenance === `Imported from ${memory.sourceApp}`
    ? memory.sourceApp
    : null;
}

/** One app action a Bot reads facts in from: the API's `MemorySource`, with the Bot as `botId`. */
export type MemorySource = ApiMemorySource;
/** One of a Bot's read actions it could read facts in from. */
export type MemorySourceTool = ApiMemorySourceTool;

/** A source a Bot could read, with the app it reads and its own name always known. */
export type SourceChoice = MemorySourceTool & { app: string; label: string };
/** The sources one app offers, under the app's name. */
export type SourceGroup = { value: string; items: SourceChoice[] };

/** The heading for sources whose app can't be told from what the server sent. */
export const OTHER_APPS = "Other connectors";

/**
 * A source's app and its own name. A server from before `app` and `label` sends only `title`,
 * written "App: Source", so the app is read from before its first ": " and the name from after it.
 */
export function sourceChoice(tool: MemorySourceTool): SourceChoice {
  const at = tool.title.indexOf(": ");
  const app =
    tool.app?.trim() || (at > 0 ? tool.title.slice(0, at).trim() : "");
  const label =
    tool.label?.trim() ||
    (at > 0 ? tool.title.slice(at + 2).trim() : tool.title.trim());
  return { ...tool, app: app || OTHER_APPS, label: label || tool.ref };
}

/**
 * A Bot's sources, one group per app, the apps and the sources in each in alphabetical order, as
 * the server sorts them (an older server sent them in no order).
 */
export function sourceGroups(
  tools: readonly MemorySourceTool[],
): SourceGroup[] {
  const byName = (a: string, b: string) =>
    a.localeCompare(b, undefined, { sensitivity: "base" });
  const choices = tools.map(sourceChoice).sort(
    (a, b) =>
      // Sources whose app is unknown go last, under their own heading.
      Number(a.app === OTHER_APPS) - Number(b.app === OTHER_APPS) ||
      byName(a.app, b.app) ||
      byName(a.label, b.label),
  );
  const groups: SourceGroup[] = [];
  for (const choice of choices) {
    const last = groups.at(-1);
    if (last?.value === choice.app) last.items.push(choice);
    else groups.push({ value: choice.app, items: [choice] });
  }
  return groups;
}

/**
 * Whether a source matches what was typed in the picker's search: every word typed is in its name,
 * its app's name or what it brings in, in any case.
 */
export function sourceMatches(choice: SourceChoice, typed: string): boolean {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const text =
    `${choice.label} ${choice.app} ${choice.description}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

export const memoryKeys = {
  all: ["memory"] as const,
  sources: ["memory", "sources"] as const,
  available: (id: string) => ["memory", "available", id] as const,
  /** The Memory page's list, a page at a time, for what was typed in its search ("" for none). */
  pages: (search: string) => ["memory", "pages", search] as const,
  /** Every search's paged list: what each `pages` key starts with. */
  everyPage: ["memory", "pages"] as const,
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
          { signal, fallback: "Could not load connector actions" },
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
    input as UpdateMemoryRequest,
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

/** What an import kept, and where: the API's `MemoryImport`. */
export type MemoryImportResult = MemoryImport;
/**
 * What another assistant answered to the memory prompt, and which assistant it was, with the key of
 * the paste: the same for every press of it, so a press again gets the first press's answer.
 */
export type MemoryImportInput = ImportMemoriesRequest & { key: string };

/**
 * Bring in what another assistant answered to the memory prompt: its facts into the person's
 * memory (their standing instructions where OpenBot keeps no memory), its instructions under their
 * standing instructions. Pressing it twice, or pasting the same answer again, adds nothing.
 */
export const importMemories = ({ key, ...input }: MemoryImportInput) =>
  importMemoriesOperation(
    organizationId(),
    ME,
    input,
    { "Idempotency-Key": key },
    { fallback: "Couldn't bring in that answer" },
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

/*
 * A memory is drawn from two kinds of read: the whole list (`memoryKeys.all`, exactly, an array) and
 * the Memory page's list a page at a time (every search under `memoryKeys.everyPage`, an infinite
 * query). Every write below draws into both, each in its own shape: a change made to the whole list
 * alone never reaches the Memory page. Nothing else under `["memory"]` holds memories (the sources
 * and a Bot's read actions are lists too), so nothing is drawn by the `["memory"]` prefix.
 */

/** `change` made to the whole list and to each page of every paged list already read. */
function inMemoryLists(
  queryClient: QueryClient,
  change: (memories: MemoryRecord[]) => MemoryRecord[],
) {
  queryClient.setQueryData<MemoryRecord[]>(
    memoryKeys.all,
    (memories) => memories && change(memories),
  );
  inEveryList(queryClient, memoryKeys.everyPage, "memories", change);
}

/**
 * One memory as the server answered it, in its place wherever it is listed. A new one is added at
 * the end of the whole list, and at the top of the Memory page's unsearched list, which is newest
 * first (a search's list gets it when it is read again, the server deciding whether it matches).
 */
function withMemory(queryClient: QueryClient, memory: MemoryRecord) {
  const listed = (memories: MemoryRecord[]) =>
    memories.some((entry) => entry.id === memory.id);
  const fresh = !listed(queryClient.getQueryData(memoryKeys.all) ?? []);
  inMemoryLists(queryClient, (memories) =>
    memories.map((entry) => (entry.id === memory.id ? memory : entry)),
  );
  queryClient.setQueryData<MemoryRecord[]>(memoryKeys.all, (memories) =>
    memories && fresh ? [...memories, memory] : memories,
  );
  queryClient.setQueryData<InfiniteData<MemoryPage, string>>(
    memoryKeys.pages(""),
    (data) => {
      const [first, ...rest] = data?.pages ?? [];
      if (!data || !first || data.pages.some((page) => listed(page.memories)))
        return data;
      return {
        ...data,
        pages: [{ ...first, memories: [memory, ...first.memories] }, ...rest],
      };
    },
  );
}

/** The new fact in the list from the server's answer, so the dialog closes on it. */
export const createMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: createMemory,
    onSuccess: (memory) => withMemory(queryClient, memory),
    onSettled: () => refreshMemory(queryClient),
  });

type MemoryWrite = { id: string; input: MemoryChange };

/** The list with a switch's pressed value in it. */
const switched = (
  memories: MemoryRecord[],
  { id, input: { enabled } }: MemoryWrite,
) =>
  enabled === undefined
    ? memories
    : memories.map((memory) =>
        memory.id === id ? { ...memory, enabled } : memory,
      );

/**
 * Change a memory. Whether Bots use it is a switch, drawn in its new place from the frame it is
 * pressed in, in the whole list and every page of the Memory page's (`optimistically` and
 * `optimisticallyAcross`), and put back in each with the server's reason when refused. New words and
 * a confirmation are drawn from the server's answer, when it has saved them.
 */
export const updateMemoryMutationOptions = (queryClient: QueryClient) => {
  const mutationKey = [...memoryKeys.all, "write"];
  const whole = optimistically<MemoryWrite, MemoryRecord[]>(queryClient, {
    mutationKey,
    queryKey: memoryKeys.all,
    apply: switched,
  });
  const paged = optimisticallyAcross<MemoryWrite>(queryClient, {
    mutationKey,
    queryKey: () => memoryKeys.everyPage,
    apply: (data, write) =>
      write.input.enabled === undefined
        ? undefined
        : changedList<MemoryRecord>(data, "memories", (memories) =>
            switched(memories, write),
          ),
    // The whole write's own refresh reads everything under `["memory"]` again, pages included.
    refresh: () => [],
  });
  return mutationOptions({
    mutationKey,
    mutationFn: ({ id, input }: MemoryWrite) => updateMemory(id, input),
    onMutate: async (write: MemoryWrite) => {
      const kept = await whole.onMutate(write);
      const pages = await paged.onMutate(write);
      return { ...kept, pages };
    },
    onError: (error, write, kept) => {
      whole.onError(error, write, kept);
      paged.onError(error, write, kept?.pages);
    },
    onSuccess: (memory) => withMemory(queryClient, memory),
    onSettled: (memory, error, write, kept) => {
      paged.onSettled(memory, error, write, kept?.pages);
      whole.onSettled(memory, error, write, kept);
    },
  });
};

/**
 * Forget a memory. It leaves the list once the server has forgotten it: until then Bots still use
 * it, so its row stays.
 */
export const deleteMemoryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: deleteMemory,
    onSuccess: (_answer, id) =>
      inMemoryLists(queryClient, (memories) =>
        memories.filter((memory) => memory.id !== id),
      ),
    onSettled: () => refreshMemory(queryClient),
  });

/**
 * Bring in another assistant's answer. Memory and standing instructions are both read again
 * afterwards, since either may have changed.
 */
export const importMemoriesMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: importMemories,
    onSettled: () => {
      refreshMemory(queryClient);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: settingsKeys.instructions(),
        }),
      );
    },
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
