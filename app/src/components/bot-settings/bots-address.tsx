import {
  BOT_TEMPLATE_CATEGORIES,
  type BotTemplateCategory,
  botTemplate,
} from "@openbot/shared/bot-templates";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";
import { z } from "zod";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { botsPageSearch } from "@/lib/agents/form";
import { type BotMakerRequest, openBotMaker } from "@/lib/bot-maker";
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

/** What an address of today's Bots pages opens in the new design. */
export type BotsAddress =
  | { kind: "explore" }
  | { kind: "maker"; request: Omit<BotMakerRequest, "opener"> };

/** The Bots page's address `pathname` with `search`, as the new design opens it; null for any other. */
export function botsAddress(
  pathname: string,
  search: Record<string, unknown>,
): BotsAddress | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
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

/** Open what a Bots page's address opens, over the screen the person is on. */
export function useOpenBotsAddress(): (address: BotsAddress) => void {
  const panel = useSidePanel();
  return useCallback(
    (address) => {
      if (address.kind === "explore") openExploreBots(panel);
      else openBotMaker(address.request);
    },
    [panel],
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
