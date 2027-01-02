/**
 * EVERYTHING A BOT'S MAIN CHAT AND ITS SUBTHREADS ADD TO THE CONVERSATION SCREEN, IN ONE PLACE: the phone's copy of the
 * web app's main-chat view.
 *
 * - The new design off (`look` false): nothing. The screen is today's, unchanged.
 * - The new design on, without main chats from this server: the new look over today's conversation (the message box
 *   and the person's bubbles in the Bot's finish), nothing else.
 * - Both, in a main chat or a subthread: what to leave out of the transcript (`shownWork`), where the unread line goes
 *   (`nextDivider`), tagging Bots in the message box and the line that says what Send will do, the bar heading the
 *   screen, and in a subthread its Bot drives the bar with Take over in place of the box, or in one the person took
 *   over, Hand back on the box's + menu.
 */
import { router, useFocusEffect } from "expo-router";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AccessibilityInfo } from "react-native";
import type { ConversationMessage } from "../api";
import type { Conversation } from "../api/generated/model";
import { authClient } from "../auth";
import type { FinishedBot } from "../bot-finish";
import type {
  ComposerLook,
  ComposerMenuRow,
  ComposerTags,
} from "../components/composer";
import { CHECKS_SAID, type ShownName } from "../coordinator";
import { queries } from "../queries";
import { shownTitle } from "../shared-copy/conversation-title";
import { takeMention } from "../shared-conversation/mention-request";
import { opensAs } from "../shared-conversation/offered";
import { useSubthreadMenu } from "../subthreads/use-subthread-menu";
import { useLoad } from "../use-load";
import { readThroughOf, refusalSaid, takeOver } from "./api";
import { backBotOf } from "./back-bot";
import type { ChatMenuRowId } from "./chat-menu";
import {
  canHandBack,
  composerLocked,
  handBackWork,
  type Waiting,
} from "./driver";
import { DriverBar } from "./driver-bar";
import { handRowsUnder } from "./hand-row";
import { BackToBot, ChatMenu, MainChatTitle, SubthreadTitle } from "./heading";
import { readSubthreadJob, type SubthreadJob } from "./job-end-rows";
import { type ChatPaint, useChatPaint } from "./paint";
import { chatPlaceOf, drivenChat } from "./place";
import { backToBot as backToBotOf, runChatRow } from "./run-chat-row";
import { type ScopeBot, ScopeLine } from "./scope-line";
import { canTag, type SendScope, sendScope } from "./send-scope";
import { hiddenIds, shownWork, type WorkEntry } from "./shown-work";
import {
  type Divider,
  type DividerLabel,
  dividerRow,
  nextDivider,
} from "./unread-divider";
import { heardTag, mergedTags, readTags } from "./work-history";
import type { WorkTag } from "./work-tags";

/** How near the newest message the person must be, in points, to have seen what arrives. */
const FOLLOWING = 80;

const ALWAYS_OPEN = () => true;
const NEVER = () => false;
const NO_TAGS: ReadonlyMap<string, WorkTag> = new Map();

type ListedBot = FinishedBot & { name: string };

export type MainChatInput = {
  /** The new design is on for the person (`useRedesign().on`). */
  look: boolean;
  /** This OpenBot serves main chats (`useRedesign().mainConversations`). */
  mainChats: boolean;
  channelId: string;
  conversation: Conversation | undefined;
  /** Every Bot the person can reach, from the Bot list the screen reads: for names and orbs, hidden ones included. */
  bots: readonly ListedBot[] | undefined;
  /**
   * The Bots the person picks from (../use-pickable-bots.ts): none hidden, not the coordinator's, in their own order.
   * Only these are offered to tag.
   */
  pickable: readonly ListedBot[] | undefined;
  /** The transcript as drawn, newest first. */
  messages: readonly ConversationMessage[];
  /**
   * How a screen names a Bot, by the one rule (../use-listed-bots.ts `shown`): the coordinator's Bot, in the new design,
   * is the checks across Bots, never "Chief of Staff", on the driver bar, Back and Hand back.
   */
  shown: (botId: string, name: string) => ShownName;
  /** What waits on the person here: an approval on its card. */
  waiting: Waiting;
  /** Shows the waiting card, for the driver bar's Review button. */
  onReview?: () => void;
  /** Something is typed in the message box and not sent. */
  unsent: boolean;
  /**
   * Whether the work waits on the person at its Bot's computer now (an open request on it), read when Hand back is
   * pressed: the sheet then says computer control stays the same.
   */
  computerStep?: () => boolean;
  /**
   * Add people can start a shared conversation from this one: the server offers them to the person, and this is
   * neither a group nor a task's own conversation. The bar's more menu offers it then.
   */
  addPeople?: boolean;
};

export type MainChat = {
  /** A main chat or a subthread, with main chats served: everything below may be set. */
  on: boolean;
  /** The chat's own Bot, in a main chat or a subthread. */
  leadId?: string;
  /** A Bot's main chat (not one of its subthreads). */
  isMain: boolean;
  /** The message box's new look, when the new design is on. */
  composerLook?: ComposerLook;
  /** The Bot's paint for the person's bubbles, when the new design is on. */
  paint?: ChatPaint;
  /** Left out of the transcript. */
  hidden?: ReadonlySet<string>;
  /** The hand-off rows under a message (the jobs it is the live mention of), and whether its tool count goes. */
  handRows?: (message: ConversationMessage) => {
    jobs: readonly string[];
    noCount: boolean;
  };
  /** The message the unread line is drawn above, and its words. */
  divider?: { at: string; label: DividerLabel };
  /** What Send does with the tagged Bots, or null for an ordinary message. */
  scope: SendScope | null;
  tags?: ComposerTags;
  menu?: readonly ComposerMenuRow[];
  /** The line at the top of the box. */
  scopeLine?: ReactNode;
  /** The driver bar, in place of the box. */
  inPlace?: ReactNode;
  /** A Take over the server refused, in its words. */
  notice?: string;
  /** In a subthread, its job: whether its Bot still drives, how it ended, and where each line it ended on sits. */
  job?: SubthreadJob;
  /** The middle of the bar heading the screen. */
  title?: ReactNode;
  /** The start of the bar, in a subthread: Back to its Bot. */
  back?: ReactNode;
  /** The end of the bar: its more (...) menu, which takes the place of the bar's own Add people. */
  actions?: ReactNode;
  /** Tell it the person sent: the tags go, and so does the unread line. */
  onSent: () => void;
  /** Tell it every live event on the conversation's socket: a message's work tag comes as one. */
  hear: (event: unknown) => void;
  /** Tell it where the list is scrolled to (an inverted list: 0 is the newest message). */
  scrolled: (offset: number) => void;
};

export function useMainChat(input: MainChatInput): MainChat {
  const { conversation, bots } = input;
  const place =
    input.look && input.mainChats && conversation
      ? chatPlaceOf(conversation)
      : null;
  const leadId = place?.lead ?? conversation?.botIds[0];
  const leadBot = bots?.find((bot) => bot.id === leadId);
  const paint = useChatPaint(input.look ? leadBot : undefined);
  const [tagged, setTagged] = useState<readonly string[]>([]);
  const [live, setLive] = useState<ReadonlyMap<string, WorkTag>>(NO_TAGS);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [divider, setDivider] = useState<Divider | null>(null);
  const following = useRef(true);
  const opened = useRef<string | null>(null);
  const seen = useRef(new Set<string>());
  // Another conversation on this screen starts again.
  const [heldFor, setHeldFor] = useState(input.channelId);
  if (heldFor !== input.channelId) {
    setHeldFor(input.channelId);
    setTagged([]);
    setLive(NO_TAGS);
    setNotice("");
    setDivider(null);
  }
  const on = place !== null;
  /*
   * Where a subthread's Back goes for this person (the one rule, ../shared-copy/way-back.ts): the Bot it was started
   * with for whoever started it, else the first of its Bots they can use; null where none is theirs, and the bar's
   * own back goes where they came from. SEEN IN REAL USE: a member of a shared subthread whose Bots were all the
   * owner's was offered "Back to" the owner's private Bot, into a main chat only the owner can open.
   */
  const back = conversation ? backBotOf(conversation, bots) : undefined;
  // A subthread's own rows of its bar menu: Rename, Pin, Move to…, Schedule a routine, Archive, Delete or Leave.
  const ownMenu = useSubthreadMenu({
    conversation,
    leadId: place?.lead,
    enabled: place?.kind === "subthread",
    // Deleted or left, it is gone from under the person: back to its Bot's main chat first, as Back to {Bot} goes.
    leave: () =>
      conversation && back
        ? backToBotOf(conversation, back.id)
        : router.dismissTo("/"),
  });
  // Files and links is offered where the server lists a conversation's files.
  const { data: session } = authClient.useSession();
  const deployment = useLoad(queries.deployment(), on && Boolean(session)).data;
  const files = deployment?.conversationFiles === true;
  // A web page opens where people open this OpenBot, in the organization they work in here (../web-app-page.ts).
  const organizationId = useLoad(
    queries.organizations(),
    on && Boolean(session),
  ).data?.currentId;
  // The job done in this subthread, newest first, for the name Hand back gives the work (`handBackWork`).
  const jobTitle = useLoad(
    queries.tasks(),
    place?.kind === "subthread" && Boolean(session),
  )
    .data?.filter((task) => task.conversationId === conversation?.id)
    .reduce<{ title: string; updatedAt: string } | null>(
      (last, task) =>
        last === null || task.updatedAt > last.updatedAt ? task : last,
      null,
    )?.title;

  // Oldest first, as the rules read them: the people's and the Bots' messages, each with its work tag.
  const read = useMemo(
    () => (on ? readTags(input.messages) : NO_TAGS),
    [on, input.messages],
  );
  const tags = useMemo(() => mergedTags(read, live), [read, live]);
  const entries = useMemo<WorkEntry[]>(
    () =>
      on
        ? input.messages
            .filter(
              (message) => message.role === "person" || message.role === "bot",
            )
            .map(
              (message): WorkEntry => ({
                id: message.id,
                from: message.role === "person" ? "person" : "bot",
                tag: tags.get(message.id) ?? null,
              }),
            )
            .reverse()
        : [],
    [on, input.messages, tags],
  );
  const shown = useMemo(
    () => shownWork(entries, ALWAYS_OPEN, NEVER),
    [entries],
  );
  const hidden = useMemo(() => hiddenIds(shown), [shown]);
  // The hand-off rows under a message, and whether its tool count goes (./hand-row.ts).
  const handRows = useCallback(
    (message: ConversationMessage) =>
      handRowsUnder(
        message,
        tags.get(message.id) ?? null,
        shown.get(message.id),
      ),
    [tags, shown],
  );

  /*
   * THE JOB THE BOT DOES IN THIS SUBTHREAD, by the web app's rule (../shared-copy/job-end.ts): the one under way, else
   * the newest. Once it has ended its Bot no longer drives here, so there is no driver bar and the message box is the
   * person's; the subthread says how it ended, with the line OpenBot said as it ended and the strip under it
   * ("{Bot} · Stopped"), until the person writes there again. Each line it ended on stays in the history, at its
   * moment. FOUND ON 1.5: the phone never read the job, so a job the person stopped kept "{Bot} is driving" with Take
   * over, and its subthread ended on its last step with nothing saying how it ended.
   */
  const jobHere = place?.kind === "subthread";
  const tasks = useLoad(queries.tasks(), jobHere && Boolean(session)).data;
  // Taken over since its job was handed out (the server's `run` goes up on every take over and hand back), or now.
  const driven = conversation ? drivenChat(conversation) : null;
  const takenOver = driven !== null && (driven.run > 0 || driven.tookOver);
  const job = useMemo<SubthreadJob | undefined>(
    () =>
      jobHere
        ? readSubthreadJob(
            tasks,
            input.channelId,
            input.messages,
            leadId ?? "",
            takenOver,
          )
        : undefined,
    [jobHere, tasks, input.channelId, input.messages, leadId, takenOver],
  );

  // The unread line, in a main chat: placed once as it opens, moved only by what arrives while the person reads
  // further up, and gone once they send.
  const inMain = place?.kind === "main";
  useEffect(() => {
    if (!inMain || entries.length === 0) return;
    if (opened.current !== input.channelId) {
      opened.current = input.channelId;
      seen.current = new Set(entries.map((entry) => entry.id));
      setDivider(
        nextDivider(null, {
          type: "opened",
          entries,
          readThrough: readThroughOf(input.channelId),
        }),
      );
      return;
    }
    const arrived = entries
      .map((entry) => entry.id)
      .filter((id) => !seen.current.has(id));
    if (arrived.length === 0) return;
    for (const id of arrived) seen.current.add(id);
    setDivider((held) =>
      nextDivider(held, {
        type: "arrived",
        entries,
        arrived,
        atEnd: following.current,
      }),
    );
  }, [entries, inMain, input.channelId]);

  const hear = useCallback(
    (event: unknown) => setLive((held) => heardTag(held, event)),
    [],
  );
  const scrolled = useCallback((offset: number) => {
    following.current = offset < FOLLOWING;
  }, []);
  const onSent = useCallback(() => {
    setTagged([]);
    setDivider((held) => nextDivider(held, { type: "sent" }));
  }, []);
  // Back from a subthread's Participants with a Bot to mention (app/participants.tsx): it is tagged in the box, as
  // the web app's row puts it there. Taken only where the box takes tags, so a shared conversation's pick stays its own.
  const channelId = input.channelId;
  useFocusEffect(
    useCallback(() => {
      if (!on) return;
      const pick = takeMention(channelId);
      if (pick?.kind !== "bot") return;
      setTagged((held) => (held.includes(pick.id) ? held : [...held, pick.id]));
    }, [on, channelId]),
  );

  const off: MainChat = {
    on: false,
    isMain: false,
    scope: null,
    onSent,
    hear,
    scrolled,
    ...(input.look ? { composerLook: { paint: paint?.composer }, paint } : {}),
  };
  if (!place || !conversation) return off;

  const named = (id: string): ScopeBot & { checks: boolean } => {
    const bot = bots?.find((one) => one.id === id);
    const said = input.shown(id, bot?.name ?? "Bot");
    // No record of the Bot, or the checks across Bots: the neutral orb, never a colour worked out from its id.
    return said.checks
      ? { id, name: said.name, seed: null, finish: null, checks: true }
      : {
          id,
          name: said.name,
          seed: bot?.avatarSeed || null,
          finish: bot?.finish,
          checks: false,
        };
  };
  const lead = named(place.lead);
  const chat = drivenChat(conversation);
  const scope = sendScope(place, tagged);
  const byId = new Map(
    [...(bots ?? []).map((bot) => bot.id), place.lead].map((id) => [
      id,
      named(id),
    ]),
  );
  const taggable = (input.pickable ?? [])
    .filter((bot) => canTag(place, bot.id))
    .map((bot) => named(bot.id));
  // The one title every list gives it (shared/conversation-title.ts `shownTitle`), its row's among them: never `name`,
  // its Bots' names, which headed a shared conversation "General Assistant, Courier".
  const title = shownTitle({ ...conversation, main: false }, "");

  const takeOverNow = () => {
    setPending(true);
    setNotice("");
    takeOver(conversation.id, chat.run)
      .then(() =>
        AccessibilityInfo.announceForAccessibility(
          `You took over ${title}. You can send a message.`,
        ),
      )
      .catch((error: unknown) =>
        setNotice(
          refusalSaid(error, "Couldn't take over this subthread. Try again."),
        ),
      )
      .finally(() => setPending(false));
  };

  const openBotSettings = () =>
    router.push({ pathname: "/bot", params: { botId: lead.id } });
  // The checks across Bots have no chat to go back to: what they found is in the Inbox (the phone's /approvals).
  const backToBot = () =>
    lead.checks
      ? router.push({ pathname: "/approvals" })
      : back && backToBotOf(conversation, back.id);
  // The Bot its menu's Back to and Bot settings name: a main chat's own, else the one Back goes to, or none.
  const menuBot =
    place.kind === "main" || lead.checks
      ? { id: lead.id, name: lead.name }
      : back;
  // Every row's press, the same as on a row's options sheet (./run-chat-row.ts).
  const menuPressed = (row: ChatMenuRowId) =>
    runChatRow(row, {
      conversation,
      leadId: menuBot?.id ?? lead.id,
      runOwn: ownMenu.run,
      appUrl: deployment?.appUrl,
      organizationId,
    });
  const kind = place.kind;
  const inSubthread = kind === "subthread" && conversation.originConversationId;

  return {
    ...off,
    on: true,
    leadId: place.lead,
    isMain: place.kind === "main",
    hidden,
    handRows,
    ...(divider
      ? (() => {
          const at = dividerRow(
            divider,
            entries.map((entry) => entry.id),
            (id) => !hidden.has(id),
          );
          return at ? { divider: { at, label: divider.label } } : {};
        })()
      : {}),
    scope,
    tags: {
      bots: taggable,
      tagged: tagged.map(named),
      onTag: (botId) =>
        setTagged((held) => (held.includes(botId) ? held : [...held, botId])),
      onUntag: (botId) =>
        setTagged((held) => held.filter((id) => id !== botId)),
    },
    ...(scope ? { scopeLine: <ScopeLine scope={scope} bots={byId} /> } : {}),
    ...(job ? { job } : {}),
    ...(notice && composerLocked(chat) && (job?.driving ?? true)
      ? { notice }
      : {}),
    ...(composerLocked(chat) && (job?.driving ?? true)
      ? {
          inPlace: (
            <DriverBar
              bot={lead}
              waiting={input.waiting}
              pending={pending}
              paint={paint}
              onTakeOver={takeOverNow}
              {...(input.onReview ? { onReview: input.onReview } : {})}
            />
          ),
        }
      : {}),
    ...(canHandBack(chat)
      ? {
          menu: [
            {
              id: "hand-back",
              title: lead.checks
                ? CHECKS_SAID.handBack
                : `Hand back to ${lead.name}`,
              image: "arrow.uturn.backward",
              // The + says so: "Attach a file or hand back to {Bot}", as the web app's does.
              named: true,
              onPress: () =>
                router.push({
                  pathname: "/hand-back",
                  params: {
                    channelId: conversation.id,
                    bot: lead.name,
                    // The Bot and the work first: the job's own name, else the subthread's, never the Bot's
                    // (`handBackWork`, shared/hand-back-words.ts).
                    work:
                      handBackWork(lead.name, jobTitle, conversation.name) ??
                      "",
                    waiting:
                      input.waiting.kind === "none" ? "" : input.waiting.kind,
                    // The work waits at the Bot's computer: Hand back leaves it, and says so.
                    computer: input.computerStep?.() ? "1" : "",
                    unsent: input.unsent ? "1" : "",
                  },
                }),
            },
          ],
        }
      : {}),
    title:
      kind === "main" ? (
        <MainChatTitle bot={lead} onOpenSettings={openBotSettings} />
      ) : (
        <SubthreadTitle title={title} />
      ),
    // With none of its Bots the person's, no Back to {Bot}: the bar's own back goes where they came from.
    ...(inSubthread && (lead.checks || back)
      ? {
          back: (
            <BackToBot
              botName={lead.checks ? "Inbox" : (back?.name ?? lead.name)}
              onPress={backToBot}
            />
          ),
        }
      : {}),
    // A subthread whose main chat the phone can't name has no Back to its Bot, so its menu is left out with it.
    ...(kind === "main" || inSubthread
      ? {
          actions: (
            <ChatMenu
              kind={kind}
              botName={menuBot?.name ?? null}
              addPeople={Boolean(input.addPeople)}
              files={files}
              group={opensAs(conversation, false) === "group"}
              {...(ownMenu.input ? { subthread: ownMenu.input } : {})}
              onPress={menuPressed}
            />
          ),
        }
      : {}),
  };
}
