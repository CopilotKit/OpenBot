import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import type {
  WindowsComputerMachine,
  WindowsComputerMachinePage,
} from "@/lib/api/generated/model";
import {
  createPersonWindowsComputer,
  forgetPersonWindowsComputer,
  listWindowsComputers,
  removePersonWindowsComputer,
} from "@/lib/api/generated/windows-computer/windows-computer";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";

/** The Windows computers OpenBot made for people, and whether it can make another (`api/openapi/windows-computer.yaml`). */
export type { WindowsComputerMachine };

export const windowsMachinesKey = ["windows-computer", "machines"] as const;

export interface WindowsMachines {
  machines: WindowsComputerMachine[];
  /** Whether OpenBot can make another Windows computer now, as the first page said. */
  creation: WindowsComputerMachinePage["creation"];
}

/** Every Windows computer, newest first: follows `nextCursor` through every page. Errors are thrown for the caller to show. */
export function windowsMachinesQueryOptions() {
  return queryOptions({
    queryKey: windowsMachinesKey,
    queryFn: async ({ signal }): Promise<WindowsMachines> => {
      const fetchPage = (cursor: string | undefined) =>
        listWindowsComputers(
          organizationId(),
          cursor ? { cursor } : undefined,
          { signal, fallback: "Couldn't load the Windows computers." },
        );
      // `creation` is the first page's, which everyPage always reads: whether OpenBot can make another now.
      let creation: WindowsMachines["creation"] | undefined;
      const machines = await everyPage(async (cursor) => {
        const page = await fetchPage(cursor);
        creation ??= page.creation;
        return { items: page.machines, nextCursor: page.nextCursor };
      });
      return { machines, creation: creation as WindowsMachines["creation"] };
    },
    // A computer still being made, woken or removed changes without anyone acting: follow it until it settles.
    refetchInterval: (query) =>
      query.state.data?.machines.some(
        (m) =>
          m.state === "creating" ||
          m.state === "waking" ||
          (m.state === "removing" && !m.error),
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
