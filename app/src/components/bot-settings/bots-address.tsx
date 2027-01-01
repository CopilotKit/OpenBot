import {
  BOT_TEMPLATE_CATEGORIES,
  type BotTemplateCategory,
  botTemplate,
} from "@openbot/shared/bot-templates";
import {
  useBlocker,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { z } from "zod";
import { usePlanPanel } from "@/components/planning/openers";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import type { NewRoutineRequest } from "@/components/routines/new-routine-here";
import { botsPageSearch } from "@/lib/agents/form";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { type BotMakerRequest, openBotMaker } from "@/lib/bot-maker";
import { useRedesign } from "@/lib/deployment/queries";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { queryClient } from "@/query-client";
import { openExploreBots } from "./explore-bots";

/*
 * TODAY'S BOTS PAGES IN THE NEW DESIGN. The design has no Bots page: Explore Bots is a side panel
 * beside whatever the person is looking at, and Templates is a screen of New Bot. So every address of
 * those pages opens them there:
 *
 * - `/bots` opens Explore Bots; `/bots?new` and a link that names an agent to connect
 *   (`?agentAddress=`) open New Bot, as the design's + does;
 * - `/bots/templates` opens New Bot on Templates (Browse templates with what was searched and the
 *   category chosen, where the address names them); `/bots/templates/<id>` on that template's
 *   details, and with `?new` (Use template) New Bot filled in from it.
 *
 * A link inside the app (the search's Explore Bots, a row in Settings, a Bot's answer, a card in a
 * conversation) opens it over the screen the person is on and goes nowhere, so Back still leaves
 * that screen (`BotsAddressesOpenHere`). An address opened from outside (a bookmark, an email, a
 * reload) opens Home with it over Home (`OpenBotsAddress`), and the address is replaced, so a reload
 * doesn't open it again, as Bot settings' addresses do (shared/bot-settings-addresses.ts). Old
 * addresses that already lead to `/bots` (`/team-bots`, `/agents`, Bot admin switched off) land the
 * same way.
 *
 * Today's Routines pages go the same way, into the plan panel's views (components/planning):
 *
 * - `/routines` (and the old `/responsibilities`) opens Routines for all Bots;
 * - `/routines/new` opens it with New routine in a dialog over it, for the Bot and conversation the
 *   address names (`?agentId=`, `?channelId=`);
 * - `/routines/schedules/<id>` opens that routine's view, and `/edit` after it opens its Edit form
 *   over the view; `/routines/goals/<id>` opens that goal's view;
 * - `/routines/check-ins/<id>` opens its Bot's Proactivity, where a proactive check lives now (and
 *   Routines for all Bots when the check is no longer there).
 *
 * Where the new design isn't offered nothing changes: today's pages open as they always have.
 */

/** The Templates tab's address: what is searched and the category chosen, and `?new`. */
export const templatesPageSearch = z.object({
  q: z.string().optional(),
  category: z
    .enum(
      BOT_TEMPLATE_CATEGORIES as [
        BotTemplateCategory,
        ...BotTemplateCategory[],
      ],
    )
    .optional()
    // A category from an old link that no longer exists shows every template.
    .catch(undefined),
  new: z.boolean().optional(),
});

/** A template's address: `?new` is Use template. */
export const templatePageSearch = z.object({ new: z.boolean().optional() });

/** What an address of today's Bots and Routines pages opens in the new design. */
export type BotsAddress =
  | { kind: "explore" }
  | { kind: "maker"; request: Omit<BotMakerRequest, "opener"> }
  | { kind: "routines"; newRoutine?: NewRoutineRequest }
  | { kind: "record"; record: "routine" | "goal"; id: string; edit?: boolean }
  | { kind: "check-in"; id: string };

/** A text value of an address's search, or nothing. */
function searchText(value: unknown): string | undefined {
  // The router reads a search value that looks like a number as one.
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** Today's Routines pages' addresses, as the new design opens them; null for any other. */
function routinesAddress(
  path: string,
  search: Record<string, unknown>,
): BotsAddress | null {
  if (path === "/routines" || path === "/responsibilities")
    return { kind: "routines" };
  if (path === "/routines/new") {
    const agentId = searchText(search.agentId);
    const channelId = searchText(search.channelId);
    return {
      kind: "routines",
      newRoutine: {
        ...(agentId ? { agentId } : {}),
        ...(channelId ? { channelId } : {}),
      },
    };
  }
  const routine = /^\/routines\/schedules\/([^/]+)(\/edit)?$/.exec(path);
  if (routine?.[1])
    return {
      kind: "record",
      record: "routine",
      id: decodeURIComponent(routine[1]),
      ...(routine[2] ? { edit: true } : {}),
    };
  const goal = /^\/routines\/goals\/([^/]+)$/.exec(path);
  if (goal?.[1])
    return { kind: "record", record: "goal", id: decodeURIComponent(goal[1]) };
  const checkIn = /^\/routines\/check-ins\/([^/]+)$/.exec(path);
  if (checkIn?.[1])
    return { kind: "check-in", id: decodeURIComponent(checkIn[1]) };
  return null;
}

/** A Bots or Routines page's address `pathname` with `search`, as the new design opens it; null for any other. */
export function botsAddress(
  pathname: string,
  search: Record<string, unknown>,
): BotsAddress | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const routines = routinesAddress(path, search);
  if (routines) return routines;
  if (path === "/bots") {
    const read = botsPageSearch.safeParse(search);
    const { new: creating, agentAddress } = read.success ? read.data : {};
    if (agentAddress !== undefined)
      return { kind: "maker", request: { agentAddress } };
    if (creating === true) return { kind: "maker", request: {} };
    return { kind: "explore" };
  }
  if (path === "/bots/templates") {
    const read = templatesPageSearch.safeParse(search);
    const { q, category, new: creating } = read.success ? read.data : {};
    if (creating === true) return { kind: "maker", request: {} };
    return {
      kind: "maker",
      request: {
        startOn:
          q || category
            ? { screen: "browse", search: q, category: category ?? null }
            : { screen: "templates" },
      },
    };
  }
  const one = /^\/bots\/templates\/([^/]+)$/.exec(path);
  if (one?.[1]) {
    const template = botTemplate(decodeURIComponent(one[1]));
    const read = templatePageSearch.safeParse(search);
    // A template no longer offered opens the library, where the rest are.
    if (!template)
      return { kind: "maker", request: { startOn: { screen: "templates" } } };
    if (read.success && read.data.new === true)
      return { kind: "maker", request: { template } };
    return {
      kind: "maker",
      request: { startOn: { screen: "template", template } },
    };
  }
  return null;
}

/**
 * The Bot a proactive check belongs to, with its name, from the person's check-ins and Bots; null
 * when the check is no longer there (or either read fails).
 */
async function checkInBot(
  checkInId: string,
): Promise<{ id: string; name: string } | null> {
  try {
    const [settings, bots] = await Promise.all([
      queryClient.ensureQueryData(proactiveSettingsQueryOptions()),
      queryClient.ensureQueryData(agentListQueryOptions()),
    ]);
    const botId = settings.settings.find(
      (setting) => setting.id === checkInId,
    )?.botId;
    if (!botId) return null;
    return {
      id: botId,
      name: bots.find((bot) => bot.id === botId)?.name ?? "A Bot",
    };
  } catch {
    return null;
  }
}

/** Open what a Bots or Routines page's address opens, over the screen the person is on. */
export function useOpenBotsAddress(): (address: BotsAddress) => void {
  const panel = useSidePanel();
  const plan = usePlanPanel();
  return useCallback(
    (address) => {
      switch (address.kind) {
        case "explore":
          openExploreBots(panel);
          return;
        case "maker":
          openBotMaker(address.request);
          return;
        case "routines":
          plan.openAllRoutines(
            {},
            address.newRoutine ? { newRoutine: address.newRoutine } : {},
          );
          return;
        case "record":
          plan.openRecord({
            kind: address.record,
            id: address.id,
            ...(address.edit ? { edit: true } : {}),
          });
          return;
        case "check-in":
          void checkInBot(address.id).then((bot) => {
            if (bot) plan.openProactivity(bot);
            else plan.openAllRoutines();
          });
          return;
      }
    },
    [panel, plan],
  );
}

/**
 * A link inside the app to one of today's Bots pages opens it here, over the screen the person is on,
 * instead of going to a page the design doesn't have. The router's own way to stop a navigation
 * (`useBlocker`): the link's address never enters the history, so Back leaves the screen as before.
 * Only a push: the router's redirects (an old address that leads to `/bots`) replace and pass the
 * blocker by, and reach `OpenBotsAddress` on the way.
 */
export function BotsAddressesOpenHere() {
  const open = useOpenBotsAddress();
  useBlocker({
    shouldBlockFn: ({ next, action }) => {
      if (action !== "PUSH") return false;
      const address = botsAddress(
        next.pathname,
        next.search as Record<string, unknown>,
      );
      if (!address) return false;
      open(address);
      return true;
    },
    enableBeforeUnload: false,
  });
  return null;
}

/**
 * A page of today's whose address the new design opens in a panel (`botsAddress`): there, that
 * panel over Home (`OpenBotsAddress`); everywhere else, the page itself, as always. For the pages
 * that are only that address in the new design, the Routines pages among them.
 */
export function OpensInNewDesign({ children }: { children: ReactNode }) {
  const redesign = useRedesign();
  const location = useRouterState({ select: (state) => state.location });
  const address = redesign
    ? botsAddress(
        location.pathname,
        location.search as Record<string, unknown>,
      )
    : null;
  if (address) return <OpenBotsAddress address={address} />;
  return children;
}

/**
 * An address of today's Bots pages opened from outside the app (a bookmark, an email, a reload):
 * Home, with what it names opened over it. The address is replaced, so Back and a reload don't open it
 * again.
 */
export function OpenBotsAddress({ address }: { address: BotsAddress }) {
  const open = useOpenBotsAddress();
  const navigate = useNavigate();
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    open(address);
    void navigate({ to: "/", replace: true });
  }, [address, open, navigate]);
  return null;
}
