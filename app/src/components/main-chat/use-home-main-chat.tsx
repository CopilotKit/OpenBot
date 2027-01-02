import { homeRecipient } from "@openbot/shared/home-recipient";
import { CancelledError, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import type { ComposerDraft } from "@/components/channels/composer";
import { heldFileOf } from "@/components/channels/composer/attachments";
import { keepInRoomLeft } from "@/components/channels/composer/kept-first-message";
import {
  forgetSavedDraft,
  returnFollowUpTo,
} from "@/components/channels/composer/saved-draft";
import { sendOnOpen } from "@/components/channels/composer/send-on-open";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { useRailModel } from "@/components/redesign-shell/bot-rail/rail-model";
import type { AgentProfile } from "@/lib/agents/queries";
import { orderBots } from "@/lib/bots/order";
import { useListedBots } from "@/lib/chief-of-staff/coordinator";
import { useMainChats } from "@/lib/deployment/queries";
import { carryHomePicks } from "@/lib/main-chat/home-send";
import { openMainChatNow } from "@/lib/main-chat/mutations";
import { openWithMessage } from "@/lib/main-chat/new-subthread";
import { type SendScope, sendScope } from "@/lib/main-chat/send-scope";
import type { ConversationModelInput } from "@/lib/models/queries";
import { anySignal } from "@/lib/older-browsers";
import type { FirstTaskRun } from "@/lib/onboarding/first-task";
import { organizationSignal } from "@/lib/organizations/current";
import { useDevicePreference } from "@/lib/sidebar-layout/device";
import { arranged } from "@/lib/sidebar-layout/rail-order";
import { SendScopeLine } from "./send-scope-line";

/** Where this device remembers the Bot the person last sent to from Home (per organization). */
const REMEMBERED = "home-recipient";

const idOrNothing = (stored: unknown) =>
  typeof stored === "string" ? stored : undefined;

/**
 * The person's Bots in their own order, as every Bot picker offers them: the rail's, or today's order
 * while it is read. Home's pill and a new subthread's draft offer them so.
 *
 * Only the Bots a list shows (`useListedBots`, lib/chief-of-staff/coordinator.ts): in the new design
 * never the coordinator, and none at all until it is known which Bot that is. FOUND ON STAGING (first
 * run, 31 Dec 2026): this read the whole roster, so before the coordinator's state was in, Home's
 * default fell through to the first Bot in today's order, the Chief of Staff (the newest), and
 * onboarding's first task and Home's pill went to it. Nothing that picks from these can reach it now.
 */
export function useBotsInOwnOrder(
  agents: readonly AgentProfile[] | undefined,
): AgentProfile[] {
  const rail = useRailModel();
  const listed = useListedBots(agents);
  return useMemo(() => {
    const shown = listed ?? [];
    const byId = new Map(shown.map((bot) => [bot.id, bot]));
    const inRail = arranged(rail.order).flatMap((id) => {
      const bot = byId.get(id);
      return bot ? [bot] : [];
    });
    const rest = orderBots(shown).filter((bot) => !inRail.includes(bot));
    return [...inRail, ...rest];
  }, [listed, rail.order]);
}

/**
 * HOME, IN THE NEW DESIGN, WHERE OPENBOT KEEPS MAIN CHATS: a message goes into the picked Bot's main
 * chat with the person, not into a new conversation (HANDOFF "Home", the design's `sendFromHome`;
 * OpenBot Mobile's Home does the same, mobile/src/home-send.ts).
 *
 * - WHO. The pill in the box says who it goes to (`HomeRecipient`): a link's Bot (`?bot=`), else the
 *   one picked in the pill, else the one the words speak to by name ("Chief of Staff, plan my
 *   week"), else the one last sent to from Home on this device, else the default Bot
 *   (shared/home-recipient.ts, the same rule OpenBot Mobile's Home picks by).
 * - TAGS. A Bot tagged with `@` is one the main chat's Bot works with, as a tag in the main chat itself
 *   is (`sendScope`'s hand-off): the message goes into the main chat all the same, and the line above
 *   the box says so.
 * - SEND. The main chat is opened (or started), and opens with the message, the same conversation
 *   every time; the main chat's own screen sends it, as the browser's run, so the Bot is offered every
 *   tool this browser offers (the canvas, drawn answers, approval cards, choices and forms). Started
 *   just now, it goes as a new conversation's first message does (`openWithMessage`); already there,
 *   through its box (`sendOnOpen`). Onboarding's first task, in a main chat started just now, is sent
 *   so too, with its run joined to the onboarding attempt as before.
 *
 * Off (`on` false) with the switch off or an OpenBot that keeps no main chats: Home is today's.
 */
export function useHomeMainChat({
  agents,
  linked,
  fallback,
  addressed,
  tagged,
  draftKey,
}: {
  agents: readonly AgentProfile[] | undefined;
  /** The Bot a link names (`?bot=`), from the person's own Bots. */
  linked: AgentProfile | undefined;
  /** The default Bot. */
  fallback: AgentProfile | undefined;
  /** The Bot the box names, with `@` or by name in its words (the composer's `onAddressedChange`). */
  addressed: string | null;
  /** The Bots tagged with `@` in the box (the composer's `onTaggedChange`). */
  tagged: readonly string[];
  /** Where the box keeps its unsent words, let go once the message is sent. */
  draftKey: string;
}) {
  const on = useMainChats();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const [chosen, setChosen] = useState<string | null>(null);
  const [remembered, remember] = useDevicePreference<string | null>(
    REMEMBERED,
    null,
    idOrNothing,
  );
  const [sending, setSending] = useState(false);

  const bots = useBotsInOwnOrder(agents);

  // Words that name a Bot pick it; a Bot's `@` chip is a tag, not the recipient.
  const byWords = addressed && !tagged.includes(addressed) ? addressed : null;
  /*
   * Only what the person named themselves reaches a Bot no list shows (the coordinator, in the new
   * design): a link's `?bot=` or words that speak to it by name, as emails already sent rely on.
   * Nothing picks it for them: not the pill's list, not this device's memory of the last recipient,
   * not the default.
   */
  const named = (agents ?? []).filter(
    (bot) =>
      (bot.id === linked?.id || bot.id === byWords) &&
      !bots.some((shown) => shown.id === bot.id),
  );
  const recipient =
    homeRecipient([...bots, ...named], {
      linked: linked?.id,
      chosen: chosen ?? byWords,
      remembered: named.some((bot) => bot.id === remembered)
        ? null
        : remembered,
      fallback: fallback?.id,
    }) ?? undefined;

  const scope: SendScope | null = recipient
    ? sendScope({ kind: "main", lead: recipient.id }, tagged)
    : null;
  const nameOf = new Map(
    [...bots, ...named].map((bot) => [
      bot.id,
      {
        id: bot.id,
        name: bot.name,
        seed: bot.avatarSeed,
        finish: bot.finish ?? null,
      },
    ]),
  );
  const scopeLine = scope ? (
    <SendScopeLine bots={nameOf} scope={scope} />
  ) : undefined;

  /**
   * Send a message from Home into the recipient's main chat, and open it there. Throws when it could
   * not be sent, for the box to put the words back.
   */
  const send = async (
    draft: Pick<ComposerDraft, "text" | "attachments" | "agentIds">,
    picked: {
      /** The model picked in the box for this Bot (`usePickedBotModel`'s `pickFor`). */
      pickFor: (botId: string) => Promise<{
        pick: ConversationModelInput | null;
        notUsed?: () => void;
      }>;
      /** Skip approvals as picked in the box: null follows the Bot's own setting. */
      skipApprovals: boolean | null;
    },
    firstTaskRun?: FirstTaskRun,
    /**
     * A Bot chosen before Home was open: onboarding's first task goes to the Bot its step showed
     * (`useFirstTaskHandOff`). Only one of the Bots offered here; otherwise the pill's.
     */
    botId?: string,
  ) => {
    const { pickFor, skipApprovals } = picked;
    const to = (botId && bots.find((bot) => bot.id === botId)) || recipient;
    if (!to) return;
    // Before the handoff the message still belongs to this Home draft. A later destination wins,
    // even if the person comes straight back while the old request is still in flight.
    const visit = organizationSignal();
    const home = new AbortController();
    const signal = anySignal([visit, home.signal]);
    const keepLater = returnFollowUpTo(draftKey);
    if (!firstTaskRun)
      signal.addEventListener("abort", keepLater, { once: true });
    const stop = router.subscribe("onBeforeNavigate", ({ hrefChanged }) => {
      if (hrefChanged) home.abort(new CancelledError({ silent: true }));
    });
    setSending(true);
    try {
      const botId = to.id;
      const { pick, notUsed } = await pickFor(botId);
      const { channel: main, created } = await openMainChatNow(
        queryClient,
        botId,
        signal,
      );
      // Tagged Bots change nothing here: the main chat's Bot works with them (`sendScope`'s hand-off).
      if (firstTaskRun && created) {
        // Onboarding's first task, in a main chat started now: its screen sends it, joined as before.
        await carryHomePicks(main, { pick, skipApprovals }, signal);
        signal.throwIfAborted();
        stashFirstMessage(main.id, draft.text, [], undefined, firstTaskRun);
      } else {
        /*
         * The main chat's own screen sends it, as the browser's run with every tool it offers a Bot
         * (lib/main-chat/new-subthread.ts says why never the server's headless send): as the first
         * message of a main chat started now, or through the box of one already there, which queues
         * it while the Bot is still working.
         */
        if (created)
          await openWithMessage(
            main,
            {
              text: draft.text,
              attachments: draft.attachments,
              pick,
              skipApprovals,
            },
            signal,
          );
        else {
          await carryHomePicks(main, { pick, skipApprovals }, signal);
          signal.throwIfAborted();
          sendOnOpen(
            main.id,
            draft.text,
            draft.attachments
              .map(heldFileOf)
              .filter((file) => file !== undefined),
          );
        }
      }
      signal.throwIfAborted();
      stop();
      await navigate({
        params: { channelId: main.id },
        to: "/channel/$channelId",
      });
      visit.throwIfAborted();
      remember(botId);
      if (!firstTaskRun) {
        // The main chat's box sends only this submission. Giving it later typing too would
        // prevent the send (sendOnOpen protects an existing draft) or send words never submitted.
        forgetSavedDraft(draftKey);
        keepInRoomLeft(main.id);
        keepLater();
      }
      notUsed?.();
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      stop();
      signal.removeEventListener("abort", keepLater);
      home.abort();
      setSending(false);
    }
  };

  return {
    on,
    bots,
    recipient,
    choose: setChosen,
    scopeLine,
    send,
    sending,
  };
}
