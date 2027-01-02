import {
  infiniteQueryOptions,
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import { mayPass } from "@/lib/api/may-pass";
import type {
  LeftBehindWindowsVm,
  WindowsComputerMachine,
  WindowsComputerMachinePage,
  WindowsComputerSettings,
} from "@/lib/api/generated/model";
import {
  getWindowsComputerSettings,
  updateWindowsComputerSettings,
} from "@/lib/api/generated/organization-settings/organization-settings";
import {
  createPersonWindowsComputer,
  forgetPersonWindowsComputer,
  listLeftBehindWindowsVms,
  listWindowsComputers,
  removePersonWindowsComputer,
} from "@/lib/api/generated/windows-computer/windows-computer";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { isHeld } from "@/lib/load-failure";

/** A Windows computer OpenBot made for a person (`api/openapi/windows-computer.yaml`). */
export type { WindowsComputerMachine };

export const windowsMachinesKey = ["windows-computer", "machines"] as const;

export interface WindowsMachines {
  machines: WindowsComputerMachine[];
  /**
   * Whether OpenBot is set up to make Windows computers here, as the first page said. Not a limit: that is said when
   * one is made.
   */
  creation: WindowsComputerMachinePage["creation"];
}

/** Being removed in the background, and not yet over: a removing machine with an error is no longer being removed. */
export const beingRemoved = (machine: WindowsComputerMachine) =>
  machine.state === "removing" && !machine.error;

/**
 * Whether a removal ended between two reads of the machines: one being removed is gone (its VM deleted, or left behind
 * when that failed) or has stopped being removed (it failed).
 */
export function removalEnded(
  before: WindowsComputerMachine[] | undefined,
  after: WindowsComputerMachine[],
): boolean {
  return (before ?? []).some((was) => {
    if (!beingRemoved(was)) return false;
    const now = after.find((one) => one.personId === was.personId);
    return !now || !beingRemoved(now);
  });
}

/**
 * The VMs left behind, read again once a removal ends. A read of them already on its way (a Show more, a first read,
 * or a read again on focus or on the clock) is never cancelled: this waits for it, then reads again, so a page it
 * brought is read again too.
 */
async function readLeftBehindAgain(client: QueryClient) {
  const busy = client.isFetching({ queryKey: leftBehindWindowsVmsKey }) > 0;
  await client.invalidateQueries(
    { queryKey: leftBehindWindowsVmsKey },
    { cancelRefetch: false },
  );
  if (busy)
    await client.invalidateQueries(
      { queryKey: leftBehindWindowsVmsKey },
      { cancelRefetch: false },
    );
}

/**
 * Every Windows computer, newest first: follows `nextCursor` through every page. Errors are thrown for the caller to
 * show. A removal runs in the background after its 202, and only once it ends can it have left its VM behind, so a
 * read that sees one end reads the VMs left behind again too. By design, a removal that starts and ends between two
 * reads (made elsewhere, while nothing here was moving) isn't seen: the list's read on focus brings in what it left
 * behind. The left-behind list's own five-minute read runs only while it shows a VM and OpenBot keeps checking, so it
 * can't be counted on.
 */
export function windowsMachinesQueryOptions() {
  return queryOptions({
    queryKey: windowsMachinesKey,
    queryFn: async ({ client, signal }): Promise<WindowsMachines> => {
      const before = client.getQueryData<WindowsMachines>(windowsMachinesKey);
      const fetchPage = (cursor: string | undefined) =>
        listWindowsComputers(
          organizationId(),
          cursor ? { cursor } : undefined,
          { signal, fallback: "Couldn't load the Windows computers." },
        );
      // `creation` is the first page's, which everyPage always reads: whether OpenBot is set up to make them.
      let creation: WindowsMachines["creation"] | undefined;
      const machines = await everyPage(async (cursor) => {
        const page = await fetchPage(cursor);
        creation ??= page.creation;
        return { items: page.machines, nextCursor: page.nextCursor };
      });
      if (removalEnded(before?.machines, machines))
        inBackground(readLeftBehindAgain(client));
      return { machines, creation: creation as WindowsMachines["creation"] };
    },
    // A computer still being made, woken or removed changes without anyone acting: follow it until it settles.
    refetchInterval: (query) =>
      query.state.data?.machines.some(
        (m) =>
          m.state === "creating" || m.state === "waking" || beingRemoved(m),
      )
        ? 15_000
        : false,
  });
}

const invalidateWindowsMachines = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: windowsMachinesKey });

/**
 * Refused or not, the list is read again, behind the screen: a refusal can mean the page had the
 * settings wrong. Never waited for: the write is done when the server answers.
 */
const refreshWindowsMachines = (queryClient: QueryClient) =>
  inBackground(invalidateWindowsMachines(queryClient));

/** The machines with one as the server just answered it: in its place, or first when it is new. */
async function putMachine(
  queryClient: QueryClient,
  machine: WindowsComputerMachine,
) {
  await queryClient.cancelQueries({ queryKey: windowsMachinesKey });
  queryClient.setQueryData<WindowsMachines>(
    windowsMachinesKey,
    (list) =>
      list && {
        ...list,
        machines: list.machines.some((one) => one.personId === machine.personId)
          ? list.machines.map((one) =>
              one.personId === machine.personId ? machine : one,
            )
          : [machine, ...list.machines],
      },
  );
}

/** Make the person a Windows computer. */
export function createWindowsMachineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (personId: string): Promise<WindowsComputerMachine> =>
      createPersonWindowsComputer(
        organizationId(),
        personId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't make the Windows computer. Try again." },
      ),
    // The machine as made (or being made) is the answer, in the list at once.
    onSuccess: (machine) => putMachine(queryClient, machine),
    onSettled: () => refreshWindowsMachines(queryClient),
  });
}

/** Remove the person's Windows computer. */
export function removeWindowsMachineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (personId: string): Promise<WindowsComputerMachine> =>
      removePersonWindowsComputer(
        organizationId(),
        personId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't remove the Windows computer. Try again." },
      ),
    // The machine as it now stands (being removed) is the answer, in its row at once.
    onSuccess: (machine) => putMachine(queryClient, machine),
    // The removal itself runs in the background: the machines read that sees it end reads the VMs left behind again.
    onSettled: () => refreshWindowsMachines(queryClient),
  });
}

/**
 * Forget the person's Windows computer, where OpenBot can't delete its VM anymore: the VM stays in Azure. The server
 * refuses it where OpenBot can delete the VM, so a page from before the settings changed can't forget one by mistake.
 */
export function forgetWindowsMachineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (personId: string): Promise<void> =>
      forgetPersonWindowsComputer(
        organizationId(),
        personId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't forget the Windows computer. Try again." },
      ),
    // Forgotten is gone from the list, once the server has forgotten it.
    onSuccess: async (_done, personId) => {
      await queryClient.cancelQueries({ queryKey: windowsMachinesKey });
      queryClient.setQueryData<WindowsMachines>(
        windowsMachinesKey,
        (list) =>
          list && {
            ...list,
            machines: list.machines.filter((one) => one.personId !== personId),
          },
      );
    },
    // Refused or not, the list is read again: a refusal means the page had the settings wrong.
    onSettled: () => refreshWindowsMachines(queryClient),
  });
}

/** Who may have OpenBot make a Windows computer: only admins, or each person their own too. */
export type { WindowsComputerSettings };

export const windowsComputerSettingsKey = [
  "windows-computer",
  "settings",
] as const;

/**
 * Whether people may make their own Windows computer (`getWindowsComputerSettings`). Only an admin reads it, and only
 * where the deployment says `windowsComputerSelfService`; elsewhere it answers 404, so it is asked only there.
 */
export function windowsComputerSettingsQueryOptions() {
  return queryOptions({
    queryKey: windowsComputerSettingsKey,
    queryFn: ({ signal }): Promise<WindowsComputerSettings> =>
      getWindowsComputerSettings(organizationId(), {
        signal,
        fallback: "Couldn't load who may create Windows computers.",
      }),
  });
}

/** Let people make their own Windows computer, or keep it to admins. The switch shows what the server saved. */
export function updateWindowsComputerSettingsMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      selfService: boolean,
    ): Promise<WindowsComputerSettings> =>
      updateWindowsComputerSettings(
        organizationId(),
        { selfService },
        { "Idempotency-Key": idempotencyKey() },
        {
          fallback:
            "Couldn't change who may create Windows computers. Try again.",
        },
      ),
    onSuccess: (saved) =>
      queryClient.setQueryData(windowsComputerSettingsKey, saved),
  });
}

/** A VM OpenBot made here and couldn't delete, so it may still be running in Azure (`listLeftBehindWindowsVms`). */
export type { LeftBehindWindowsVm };

/**
 * Not under `["windows-computer"]`: a change to the person's own Windows computer reads that whole prefix again, which
 * would cancel a Show more on its way and read every page again. The list is read again only where it says so.
 */
export const leftBehindWindowsVmsKey = ["windows-vms-left-behind"] as const;

/**
 * One page of the VMs left behind, and where the next starts (null: the end). `used` is every cursor this read has
 * asked with so far, the first page's `""` included, so the next page can tell one the server hands back again; none
 * on the not-managed answer, which ends the list. `looped`: this page handed back a cursor already asked with, so the
 * list ends here, and says the server sent it in a loop.
 */
export interface LeftBehindWindowsVmPage {
  vms: LeftBehindWindowsVm[];
  nextCursor: string | null;
  used: string[];
  looped: boolean;
}

/** Where a page of the list starts: its cursor (`""` for the first), with what this read has asked and shown before it. */
export interface LeftBehindPageParam {
  cursor: string;
  used: string[];
  known: string[];
}

/** How often the list is read again while something on it can change: the server's sweep cadence. */
const LEFT_BEHIND_REFRESH_MS = 5 * 60_000;

/**
 * The paging rule of the VMs left behind: one page per request, shown as the server answered it, even with nothing on
 * it while `nextCursor` is set (Show more goes on from there). A VM already shown is left out, so one named on two
 * pages is listed once. A `nextCursor` this read already asked with would be followed forever: the page is kept, its
 * VMs shown, and marked `looped`, which ends the list. Kept, not thrown, so a read again (which reads every page kept)
 * meets the same cursor and the list stays ended. A 404 on the list's first page is the spec's not-managed answer
 * (code NOT_FOUND, identical to an unknown address, which a client reads as nothing to show): an empty list. Any
 * other failure, a 404 on a later page included, fails.
 */
export function leftBehindPage(
  param: LeftBehindPageParam,
  answer:
    | { items: LeftBehindWindowsVm[]; nextCursor: string | null }
    | { error: unknown },
): LeftBehindWindowsVmPage {
  if ("error" in answer) {
    const { error } = answer;
    if (
      param.cursor === "" &&
      error instanceof ClientError &&
      error.status === 404
    )
      return { vms: [], nextCursor: null, used: [], looped: false };
    throw error;
  }
  const used = [...param.used, param.cursor];
  const looped = answer.nextCursor !== null && used.includes(answer.nextCursor);
  const shown = new Set(param.known);
  const vms: LeftBehindWindowsVm[] = [];
  for (const item of answer.items) {
    if (shown.has(item.vm)) continue;
    shown.add(item.vm);
    vms.push(item);
  }
  return { vms, nextCursor: looped ? null : answer.nextCursor, used, looped };
}

/**
 * Whether the section shows anything from these pages: hidden only where the first page is empty and the last, and
 * the list didn't loop.
 */
export function leftBehindShown(
  pages: LeftBehindWindowsVmPage[] | undefined,
): boolean {
  const first = pages?.[0];
  return (
    first !== undefined &&
    (first.vms.length > 0 || first.nextCursor !== null || first.looped)
  );
}

/** Which read of the list failed: the first, a Show more, or a read again of the pages shown. */
export type LeftBehindRead = "first" | "more" | "again";

/** The last read of the list that failed and settled, with its error. */
export interface LeftBehindFailed {
  read: LeftBehindRead;
  error: unknown;
}

/**
 * The one message the section says: the list sent in a loop, or the failed read. `held`: the read was refused by a
 * 503 that says when to ask again, OpenBot holding off for now (`isHeld`), said calmly as every screen says it.
 * `tryAgain`: it has a Try again button, which reads the list again; never on a hold, which the app's client asks
 * again by itself once the time it gave has passed.
 */
export interface LeftBehindMessage {
  said: "looped" | LeftBehindRead;
  held: boolean;
  tryAgain: boolean;
}

export type LeftBehindView =
  | { shown: false }
  | {
      shown: true;
      vms: LeftBehindWindowsVm[];
      /** The intro about these VMs: never over a bare failure, with nothing listed and nothing to show more of. */
      intro: boolean;
      message: LeftBehindMessage | null;
      /** Show more, when there is a next page to read; it says it is loading only for its own page. */
      showMore: { disabled: boolean; loading: boolean } | null;
    };

/**
 * What the VMs left behind section shows, from the pages read, the last read that failed (`failed`, as it settled,
 * kept while the next read is on its way, so a message never changes before a read ends), and what is on its way.
 *
 * Hidden while the first page is on its way, and wherever nothing is listed: a first page empty and the last, the
 * not-managed 404, and a read again that failed while nothing was listed (nothing to say "these VMs" over, and never
 * on a deployment whose last good answer was the 404).
 *
 * At most one message, by precedence: the list sent in a loop (no retry mends it: no Try again, no Show more); the
 * first read failed (Try again); a Show more failed (said under the rows; Show more itself is the way to try again);
 * a read again failed with rows shown (may be out of date, Try again). A failed read that is OpenBot holding off is
 * said calmly, with no Try again. While that last is said, Show more is held
 * until a read again works, so a fresh page can't hide rows that may be stale. Show more is also held while any read
 * of the list is on its way: pressing it would cancel that read.
 */
export function leftBehindView({
  pages,
  failed,
  fetching,
  fetchingMore,
  hasNextPage,
}: {
  pages: LeftBehindWindowsVmPage[] | undefined;
  failed: LeftBehindFailed | null;
  fetching: boolean;
  fetchingMore: boolean;
  hasNextPage: boolean;
}): LeftBehindView {
  const held = failed !== null && isHeld(failed.error);
  if (!pages) {
    if (!failed) return { shown: false };
    return {
      shown: true,
      vms: [],
      intro: false,
      message: { said: "first", held, tryAgain: !held },
      showMore: null,
    };
  }
  if (!leftBehindShown(pages)) return { shown: false };
  const vms = pages.flatMap((page) => page.vms);
  const looped = pages.some((page) => page.looped);
  const message: LeftBehindMessage | null = looped
    ? { said: "looped", held: false, tryAgain: false }
    : failed?.read === "more"
      ? { said: "more", held, tryAgain: false }
      : failed
        ? { said: "again", held, tryAgain: !held }
        : null;
  const showMore =
    hasNextPage && !looped
      ? {
          disabled: fetching || message?.said === "again",
          loading: fetchingMore,
        }
      : null;
  return {
    shown: true,
    vms,
    intro: vms.length > 0 || showMore !== null,
    message,
    showMore,
  };
}

/**
 * The VMs OpenBot couldn't delete, newest first, a page at a time, by {@link leftBehindPage}. A cursor handed back
 * again is a server fault no retry mends: the list ends there, and it is logged to the console once per read (a read
 * again on focus or on the clock logs it again). The app's error reporting is for errors it did not handle, by its
 * `AppErrorSource`, so this is logged as other unexpected server answers are (`stopped-turn.ts`). `keepsChecking` is
 * whether the intro says OpenBot keeps checking them (the machines' `creation` is "available").
 */
export function leftBehindWindowsVmPagesQueryOptions(keepsChecking: boolean) {
  return infiniteQueryOptions({
    queryKey: leftBehindWindowsVmsKey,
    initialPageParam: {
      cursor: "",
      used: [],
      known: [],
    } as LeftBehindPageParam,
    queryFn: async ({
      pageParam,
      signal,
    }): Promise<LeftBehindWindowsVmPage> => {
      let answer: Parameters<typeof leftBehindPage>[1];
      try {
        answer = await listLeftBehindWindowsVms(
          organizationId(),
          pageParam.cursor ? { cursor: pageParam.cursor } : undefined,
          { signal, fallback: "Couldn't load the VMs left behind." },
        );
      } catch (error) {
        answer = { error };
      }
      const page = leftBehindPage(pageParam, answer);
      if (page.looped && "nextCursor" in answer)
        console.warn(
          "OpenBot's server handed the VMs left behind a cursor already read.",
          answer.nextCursor,
        );
      return page;
    },
    getNextPageParam: (
      page: LeftBehindWindowsVmPage,
      pages: LeftBehindWindowsVmPage[],
    ): LeftBehindPageParam | undefined =>
      // Looked for on every page kept, not only the last: a list that looped stays ended.
      page.nextCursor === null || pages.some((one) => one.looped)
        ? undefined
        : {
            cursor: page.nextCursor,
            used: page.used,
            known: pages.flatMap((one) => one.vms.map((vm) => vm.vm)),
          },
    // Once, for a failure that may pass if asked again (no answer, a timeout, a server error: `mayPass`). Never for
    // another refusal (a 400, or a 404 on a later page), which says the same however often it is asked. A 429 or a
    // 503 that says when to ask again is the app's client's to wait out (query-client.ts).
    retry: (failures, error) =>
      failures < 1 && (!(error instanceof ClientError) || mayPass(error)),
    // OpenBot's sweep takes VMs off the list on its own: read it again every five minutes while it shows a VM and
    // OpenBot keeps checking. Not while it shows none (nothing to take off; a removal that ends reads it again, see
    // windowsMachinesQueryOptions), nor where nothing tries them again or that isn't known, a failed machines read
    // included: nothing there moves on the clock. Always when the window comes back. A read again goes over every page
    // shown, from the first.
    refetchInterval: (query) =>
      keepsChecking &&
      (query.state.data?.pages ?? []).some((page) => page.vms.length > 0)
        ? LEFT_BEHIND_REFRESH_MS
        : false,
    refetchIntervalInBackground: false,
    // The admin can delete a VM in Azure and return inside the same-screen
    // freshness window. Even that quick return needs the current list.
    refetchOnWindowFocus: "always",
  });
}
