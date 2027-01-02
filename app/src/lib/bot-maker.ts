import type {
  BotTemplate,
  BotTemplateCategory,
} from "@openbot/shared/bot-templates";
import { useNavigate } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { aboutLine, starterFor } from "@/lib/agents/new-bot";
import type { AgentProfile } from "@/lib/agents/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { organizationSignal } from "@/lib/organizations/current";

/*
 * New Bot in the new design, opened from anywhere: the + beside the Bots, a Bot's Setup (Duplicate
 * Bot), a template. One dialog for the whole app (`BotMakerHost`, mounted once), as `openItemDialog`
 * opens the item dialog. What opened it gets focus back when it closes.
 */

export type BotMakerRequest = {
  /** Fill it in from a template, as Use template does. */
  template?: BotTemplate;
  /** Make a copy of this Bot (a Bot that runs on OpenBot), as Duplicate Bot does. */
  copyFrom?: AgentProfile;
  /** What opened it, given focus back on close. The focused element when left out. */
  opener?: HTMLElement | null;
  /** An agent's address from a link: New Bot starts on that agent, its address filled in. */
  agentAddress?: string;
  /**
   * Open on a screen other than About: the template library (Templates, or Browse templates with
   * what was searched and the category chosen) or one template's details. Today's Templates pages
   * (`/bots/templates`, `/bots/templates/<id>`) open here in the new design.
   */
  startOn?: MakerStart;
};

export type MakerStart =
  | { screen: "templates" }
  | {
      screen: "browse";
      search?: string;
      category?: BotTemplateCategory | null;
    }
  | { screen: "template"; template: BotTemplate };

type Opened = (BotMakerRequest & { key: number }) | null;

let opened: Opened = null;
let count = 0;
const listeners = new Set<() => void>();

function set(next: Opened) {
  opened = next;
  for (const listener of listeners) listener();
}

/** Open New Bot over whatever is on screen. A second call while it is open does nothing. */
export function openBotMaker(request: BotMakerRequest = {}) {
  if (opened) return;
  count += 1;
  const focused =
    typeof document === "undefined"
      ? null
      : (document.activeElement as HTMLElement | null);
  set({ ...request, opener: request.opener ?? focused, key: count });
}

export function closeBotMaker() {
  set(null);
}

export function useBotMakerRequest(): Opened {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => opened,
    () => null,
  );
}

/**
 * Where a Bot just made takes the person, for every New Bot that goes to the Bot: with the new design,
 * its main chat, where the first greeting waits; if that can't open, or without the new design, the
 * Bot's page, as today.
 */
export function useGoToNewBot(): (agentId: string) => void {
  const redesign = useRedesign();
  const navigate = useNavigate();
  const mainChat = useOpenMainChat();
  // Both the sheet exit and the first chat may finish after a switch. A cancelled
  // visit is not a refusal that should open the old Bot in the new organization.
  const visit = organizationSignal();
  const toPage = (agentId: string) =>
    void navigate({ params: { agentId }, search: {}, to: "/bots/$agentId" });
  return (agentId) => {
    if (visit.aborted) return;
    if (!redesign) return toPage(agentId);
    void mainChat.open(agentId).then((opened) => {
      if (!opened && !visit.aborted) toPage(agentId);
    });
  };
}

/**
 * Where focus goes when New Bot closes: what opened it, while it is still on the page and drawn;
 * else the first New Bot that is drawn (`data-new-bot`: the rail's +, or the phone list's); else
 * wherever the dialog's own return lands. The WAI-ARIA dialog pattern's rule: back to what opened
 * it, or, when that is gone, to the control that carries on the same work.
 */
export function returnFocusTo(
  opener: HTMLElement | null | undefined,
): HTMLElement | null {
  if (drawn(opener)) return opener;
  return (
    [...document.querySelectorAll<HTMLElement>("[data-new-bot]")].find(drawn) ??
    null
  );
}

function drawn(
  element: HTMLElement | null | undefined,
): element is HTMLElement {
  return Boolean(element?.isConnected && element.getClientRects().length > 0);
}

/** What a new Bot's first view says: the line under its name and the first thing to ask it. */
export type FirstWords = { about: string; starter: string };

/*
 * What New Bot knew when it made a Bot and the server keeps nowhere: the template it came from. Held
 * for the Bot just made, so its first view says the template's summary and offers its starter.
 */
let born: { botId: string; words: FirstWords } | null = null;

export function rememberBorn(botId: string, template: BotTemplate | undefined) {
  if (!template) {
    born = null;
    return;
  }
  born = {
    botId,
    words: {
      about: aboutLine(template.summary),
      starter: starterFor(template),
    },
  };
}

/**
 * A Bot's first words: the template's, for the Bot New Bot just made from one; else its own
 * instructions, and "What can you help me with?". Works for a connected agent too.
 */
export function firstWordsFor(bot: {
  id: string;
  roleDescription: string;
}): FirstWords {
  if (born?.botId === bot.id) return born.words;
  return {
    about:
      aboutLine(bot.roleDescription) || "What would you like to work on first?",
    starter: starterFor(undefined),
  };
}
