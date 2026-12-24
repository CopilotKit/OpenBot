import {
  type InfiniteData,
  type UseInfiniteQueryOptions,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { olderOpenBot } from "@/lib/account-deletion/queries";
import type { PickerOption } from "./paged-picker";

/**
 * The entries of the Bot and person pickers (paged-picker.tsx), and whether this OpenBot pages them.
 *
 * Every person has their own copy of the Bots OpenBot starts with, under one name, so a Bot is
 * listed with whose it is, and named on its chip the way the rest of Admin names one whose name
 * more than one Bot has: "General Assistant (Sam Lee)" (lib/agents/owners.ts `botLabels`).
 */

type Owner = { id: string; name: string | null; email: string } | null;

/** A Bot as the pickers list it: its name, and whose it is underneath. */
export function botChoice(bot: {
  id: string;
  name: string;
  owner: Owner;
}): PickerOption & { chip: string; owner: Owner } {
  return {
    value: bot.id,
    label: bot.name,
    detail: bot.owner
      ? bot.owner.name
        ? `${bot.owner.name} · ${bot.owner.email}`
        : bot.owner.email
      : "For everyone",
    chip: bot.owner
      ? `${bot.name} (${bot.owner.name ?? bot.owner.email})`
      : bot.name,
    owner: bot.owner,
  };
}

/** A person as the pickers list them: their name, and their address underneath. */
export function personChoice(person: {
  id: string;
  name: string | null;
  email: string;
}): PickerOption {
  return {
    value: person.id,
    label: person.name ?? person.email,
    detail: person.name ? person.email : undefined,
  };
}

/**
 * Whether this OpenBot pages and searches the Bots (`queryFor` is its Bot picker's pages): "paged",
 * or "whole" on an OpenBot older than the picker, which answers its address with a plain 404 and
 * still lists every Bot and person in the vocabulary, as the chips read it before.
 *
 * Asked as the page opens, for the first page the picker shows anyway, so a menu opened a moment
 * later is already the right kind. Until it answers, and when it fails for any other reason, the
 * picker is offered: it says itself why it has nothing to show.
 */
export function useBotPickerKind<Page, Key extends readonly unknown[]>(
  enabled: boolean,
  queryFor: (
    search: string,
  ) => UseInfiniteQueryOptions<Page, Error, InfiniteData<Page>, Key, string>,
): "paged" | "whole" {
  const first = useInfiniteQuery({ ...queryFor(""), enabled });
  return first.isError && olderOpenBot(first.error) ? "whole" : "paged";
}
