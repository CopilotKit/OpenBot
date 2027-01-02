import { CHECKS_SAID } from "@openbot/shared/coordinator";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentType } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { ConversationStateLine } from "@/components/channels/conversation-state";
import { Badge } from "@/components/gallery/frame";
import {
  IconArchive,
  IconArrowRight,
  IconArrowsVertical,
  IconFilter,
  IconHandStop,
  IconLogout,
  IconMessages,
  IconPencil,
  IconPin,
  IconPinnedOff,
  IconRobot,
  IconTrash,
  IconUserMinus,
  IconUserPlus,
  IconUsers,
  ListIcon,
} from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type Listed as BotNaming,
  useListedBot,
} from "@/lib/chief-of-staff/coordinator";
import { useRedesign } from "@/lib/deployment/queries";
import { relativeTimeShort } from "@/lib/relative-time";
import { useMessageListEmphasis } from "@/lib/settings/message-list";
import { DRIVER_FILTER_LABEL } from "@/lib/sidebar-layout/subthread-sections";
import { cn } from "@/lib/utils";
import { AdminChangeCard, CardLabel, CardRows } from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
import { type CardBot, CardBotOrb, cardBotOf } from "./card-bot";
import {
  ListRows,
  NothingListed,
  OrgChangeBody,
} from "./organization-card-parts";
import { type SettingsToolCardProps, spokenName } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_conversation`: the conversation list's and a conversation's menu, asked of a Bot. A list
 * is drawn with the sidebar's own row (`ChannelItemContent`: the Bot's orb, its name, the title, the
 * pin), each row opening its conversation. Who is in a group is drawn as the group's People list
 * says it. A change is the card every settings change leaves: its before and after, who it reaches,
 * and once made, the conversation as the list shows it now, or who is in the group now. Deleting
 * says it can't be undone, in the destructive tint, while it waits. Archiving shows the conversation
 * where it went (Search's Archived), unarchiving shows it back in the list, and moving a pin shows
 * every pin in its new order with the one moved marked.
 *
 * A list says what it was narrowed by: the Bot and the words in its title, and each yes-or-no
 * filter (unread, pinned, shared, waiting on you) as a chip, from the output's `filters`. With the
 * new design on, its rows are the new list's (`DesignConversationRow`).
 *
 * Drawn from the tool's structured output alone, so it is the same live and after a reload, and for
 * a Bot connected over AG-UI as for a built-in one. Stacked for the chat column.
 */

type Conversation = {
  id: string;
  title: string;
  pinned: boolean;
  group: boolean;
  current: boolean;
  botIds: string[];
  bots: string[];
};

type Listed = Omit<Conversation, "group"> & {
  lastMessageAt: string | null;
  /** Where it stands for the person (listConversations `state`), where the tool said it. */
  state?: string;
};

type Person = {
  id: string;
  name: string;
  email: string;
  creator: boolean;
  you: boolean;
};

/** What a list was narrowed by, as the tool's output says it (`filters`): each absent when unused. */
export type ListFilters = {
  bot?: string;
  search?: string;
  unread?: boolean;
  pinned?: boolean;
  shared?: boolean;
  needsInput?: boolean;
  /** The subthreads the person leads, or the ones a Bot does, as the list's filter shows them. */
  driver?: "person" | "bot";
};

export type ConversationResult = {
  action: string;
  note?: string;
  /** For list: what it was narrowed by. */
  filters?: ListFilters;
  conversation?: Conversation;
  conversations: Listed[];
  people?: Person[];
  person?: { name: string; email: string };
  /** For add_bot and remove_bot: the group's Bots, as they are now. */
  bots?: CardBot[];
  change?: ChangeView;
  /**
   * After take_over or hand_back: who drives the subthread now, from the output's
   * `driver` (`ConversationDriverChange`): `person` or `bot`; a value this app doesn't know reads as
   * the person.
   */
  driver?: string;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asText = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];

function conversationOf(value: unknown): Conversation | undefined {
  if (!isObject(value) || typeof value.id !== "string") return undefined;
  const botIds = strings(value.botIds);
  return {
    id: value.id,
    title: asText(value.title) || "New conversation",
    pinned: value.pinned === true,
    group: value.group === true || botIds.length > 1,
    current: value.current === true,
    botIds,
    bots: strings(value.bots),
  };
}

function personOf(value: unknown): Person | undefined {
  if (
    !isObject(value) ||
    typeof value.name !== "string" ||
    typeof value.email !== "string"
  )
    return undefined;
  return {
    id: typeof value.id === "string" ? value.id : value.email,
    name: value.name,
    email: value.email,
    creator: value.creator === true,
    you: value.you === true,
  };
}

const FLAGS = ["unread", "pinned", "shared", "needsInput"] as const;

/**
 * What a list was narrowed by: the output's `filters` once answered, else what the call asked
 * (`args`), so the card says the same while it runs and after a reload. Words are trimmed; anything
 * not a string or a boolean is left out.
 */
export function listFiltersOf(value: unknown): ListFilters {
  if (!isObject(value)) return {};
  const filters: ListFilters = {};
  const bot = asText(value.bot);
  const search = asText(value.search);
  if (bot) filters.bot = bot;
  if (search) filters.search = search;
  for (const flag of FLAGS)
    if (typeof value[flag] === "boolean") filters[flag] = value[flag];
  if (value.driver === "person" || value.driver === "bot")
    filters.driver = value.driver;
  return filters;
}

/** The tool's output as this card reads it, or undefined when it doesn't read as one. */
export function conversationResultOf(
  output: Record<string, unknown> | null,
): ConversationResult | undefined {
  if (!output || typeof output.action !== "string") return undefined;
  const conversation = conversationOf(output.conversation);
  const people = Array.isArray(output.people)
    ? output.people.map(personOf).filter((one) => one !== undefined)
    : undefined;
  const person = personOf({
    id: "",
    ...(isObject(output.person) ? output.person : {}),
  });
  const change = changeViewOf(output);
  const bots = Array.isArray(output.bots)
    ? output.bots
        .map((one) => cardBotOf(one))
        .filter((one) => one !== undefined)
    : undefined;
  return {
    action: output.action,
    ...(typeof output.note === "string" ? { note: output.note } : {}),
    ...(isObject(output.filters)
      ? { filters: listFiltersOf(output.filters) }
      : {}),
    ...(conversation ? { conversation } : {}),
    conversations: (Array.isArray(output.conversations)
      ? output.conversations
      : []
    ).flatMap((one): Listed[] => {
      const read = conversationOf(one);
      if (!read || !isObject(one)) return [];
      const { group: _group, ...rest } = read;
      return [
        {
          ...rest,
          lastMessageAt:
            typeof one.lastMessageAt === "string" ? one.lastMessageAt : null,
          // Where it stands for the person, as the server said it; drawn only where it knows it.
          ...(typeof one.state === "string" ? { state: one.state } : {}),
        },
      ];
    }),
    ...(people ? { people } : {}),
    ...(bots ? { bots } : {}),
    ...(person ? { person: { name: person.name, email: person.email } } : {}),
    ...(change ? { change } : {}),
    ...(isObject(output.driver) && typeof output.driver.driver === "string"
      ? { driver: output.driver.driver }
      : {}),
  };
}

type IconLike = ComponentType<{ className?: string }>;

/** Each change's mark, as the conversation's menu draws that item. */
const ACTION_ICONS: Record<string, IconLike> = {
  rename: IconPencil,
  pin: IconPin,
  unpin: IconPinnedOff,
  delete: IconTrash,
  add_person: IconUserPlus,
  remove_person: IconUserMinus,
  leave: IconLogout,
  archive: IconArchive,
  unarchive: IconArchive,
  move_pin: IconArrowsVertical,
  take_over: IconHandStop,
  hand_back: IconArrowRight,
  add_bot: IconRobot,
  remove_bot: IconRobot,
};

const iconOf = (action: string): IconLike =>
  ACTION_ICONS[action] ?? IconMessages;

/** What a call asks for, before it has an answer: "this" conversation when none was named. */
function askedTitle(args: Record<string, unknown>): string {
  const which = asText(args.conversation)
    ? "a conversation"
    : "this conversation";
  const group = asText(args.conversation) ? "a group" : "this group";
  // A person the call names by id is "someone", never the id.
  const person = spokenName(asText(args.person));
  const bot = asText(args.bot);
  const title = asText(args.title);
  switch (args.action) {
    case "rename":
      return title ? `Rename ${which} to "${title}"` : `Rename ${which}`;
    case "pin":
      return `Pin ${which}`;
    case "unpin":
      return `Unpin ${which}`;
    case "delete":
      // In a shared one it takes only the person out; the server's summary says so once decided.
      return `Delete ${which}`;
    case "archive":
      return `Archive ${which}`;
    case "unarchive":
      return `Unarchive ${which}`;
    case "move_pin":
      return `Move ${which} among your pins`;
    case "add_person":
      return person ? `Add ${person} to ${group}` : `Add someone to ${group}`;
    case "remove_person":
      return person
        ? `Take ${person} out of ${group}`
        : `Take someone out of ${group}`;
    case "add_bot":
      return bot ? `Add ${bot} to ${group}` : `Add a Bot to ${group}`;
    case "remove_bot":
      return bot ? `Take ${bot} out of ${group}` : `Take a Bot out of ${group}`;
    case "leave":
      return `Leave ${group}`;
    case "members":
      return `People in ${group}`;
    case "take_over":
      return asText(args.conversation)
        ? "Take over a subthread"
        : "Take over this subthread";
    case "hand_back":
      return asText(args.conversation)
        ? "Hand back a subthread"
        : "Hand back this subthread";
    default:
      return "Your conversations";
  }
}

/** Who a conversation is with, under the change's title. */
function captionOf(conversation: Conversation | undefined): string {
  if (!conversation || conversation.bots.length === 0) return "Conversations";
  const names = conversation.bots;
  const bots =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return conversation.group
    ? `Group conversation with ${bots}`
    : `Conversation with ${bots}`;
}

/** Said beyond the server's summary, where deleting is decided. */
const CANT_UNDO = "You can't undo this.";

/** The summary, and what it says can't be undone, apart: the second drawn in the destructive tint. */
function splitUndo(change: ChangeView): {
  change: ChangeView;
  cantUndo?: string;
} {
  const summary = change.summary.trim();
  if (!summary.endsWith(CANT_UNDO)) return { change };
  return {
    change: {
      ...change,
      summary: summary.slice(0, -CANT_UNDO.length).trim().replace(/\.$/, ""),
    },
    cantUndo: CANT_UNDO,
  };
}

export function ManageConversationCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = conversationResultOf(output);
  const action = result?.action || asText(args.action);
  if (action === "list")
    return (
      <ConversationListCard
        args={args}
        result={result}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  if (action === "members")
    return (
      <MembersCard
        args={args}
        result={result}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  const change = result?.change;
  const made = state === "done" && result !== undefined && change !== undefined;
  return (
    <AdminChangeCard
      caption={captionOf(result?.conversation)}
      footer={
        made ? (
          <ConversationChangeBody
            action={action}
            change={change}
            made
            result={result}
          />
        ) : null
      }
      icon={iconOf(action)}
      message={reason}
      state={state}
      title={change?.summary ?? askedTitle(args)}
    />
  );
}

function ConversationChangeBody({
  action,
  change,
  made,
  headline = false,
  result,
}: {
  action: string;
  change: ChangeView;
  made: boolean;
  headline?: boolean;
  result?: ConversationResult;
}) {
  const split = made ? { change } : splitUndo(change);
  const conversation = result?.conversation;
  // Who drives it, by the one rule: the checks across Bots run it, never "Chief of Staff is driving".
  const listed = useListedBot();
  const lead = conversation
    ? shownLead(listed, conversation.botIds[0], conversation.bots[0])
    : null;
  const people = result?.people;
  const pins = result?.conversations ?? [];
  const after =
    !made || !conversation ? null : action === "move_pin" && pins.length > 0 ? (
      <div data-pins-now="">
        <CardLabel>Your pins now</CardLabel>
        <CardRows className="bg-background p-1">
          <ul aria-label="Pinned" className="flex flex-col gap-0.5">
            {pins.map((pin) => (
              <li
                data-conversation-now={
                  pin.id === conversation.id ? pin.id : undefined
                }
                key={pin.id}
              >
                <ConversationRow conversation={{ ...pin, current: false }} />
              </li>
            ))}
          </ul>
        </CardRows>
      </div>
    ) : action === "archive" ? (
      <div data-conversation-now={conversation.id}>
        <CardLabel>In Archived</CardLabel>
        <CardRows className="bg-background p-1">
          <ConversationRow
            conversation={{ ...conversation, lastMessageAt: null }}
          />
        </CardRows>
      </div>
    ) : action === "rename" ||
      action === "pin" ||
      action === "unpin" ||
      action === "unarchive" ||
      action === "move_pin" ? (
      <div data-conversation-now={conversation.id}>
        <CardLabel>In your list</CardLabel>
        <CardRows className="bg-background p-1">
          <ConversationRow
            conversation={{ ...conversation, lastMessageAt: null }}
          />
        </CardRows>
      </div>
    ) : action === "take_over" || action === "hand_back" ? (
      <div data-driver={result?.driver === "bot" ? "bot" : "person"}>
        <CardLabel>Who drives it now</CardLabel>
        <CardRows className="bg-background p-1">
          <ConversationRow
            conversation={{ ...conversation, lastMessageAt: null }}
          />
          <p className="px-2.5 pt-1 pb-2 text-muted-foreground text-sm">
            {result?.driver === "bot"
              ? lead?.checks
                ? `${CHECKS_SAID.driving}.`
                : `${lead?.name ?? "The Bot"} is driving. It reports back in your chat.`
              : "You're driving. You can send a message."}
          </p>
        </CardRows>
      </div>
    ) : (action === "add_person" || action === "remove_person") &&
      people &&
      people.length > 0 ? (
      <div>
        <CardLabel>Who's in it now</CardLabel>
        <PeopleRows label={`People in ${conversation.title}`} people={people} />
      </div>
    ) : (action === "add_bot" || action === "remove_bot") &&
      result?.bots &&
      result.bots.length > 0 ? (
      <div>
        <CardLabel>Bots in it now</CardLabel>
        <BotRows bots={result.bots} label={`Bots in ${conversation.title}`} />
      </div>
    ) : null;
  return (
    <OrgChangeBody
      after={after}
      change={split.change}
      headline={headline}
      icon={iconOf(action)}
      made={made}
      {...(split.cantUndo ? { cantUndo: split.cantUndo } : {})}
    />
  );
}

/** What the approval card shows while it waits: the same body, before anything changes. */
export function ManageConversationApproval({
  change,
  asked,
}: {
  change: unknown;
  asked: Record<string, unknown>;
}) {
  const view = changeViewOf(change);
  if (!view) return null;
  return (
    <ConversationChangeBody
      action={asText(asked.action)}
      change={view}
      headline
      made={false}
    />
  );
}

/* ------------------------------------------------------------------------------------------------
 * The reads
 * --------------------------------------------------------------------------------------------- */

/**
 * One conversation as the sidebar lists it, opening it when pressed. The one the Bot runs in is
 * marked as the sidebar marks the conversation open.
 */
function ConversationRow({ conversation }: { conversation: Listed }) {
  const emphasis = useMessageListEmphasis();
  const group = conversation.botIds.length > 1;
  // Its Bots by the one rule: never the coordinator's own name.
  const listed = useListedBot();
  const names = conversation.bots.map((name, index) => {
    const botId = conversation.botIds[index];
    return botId ? listed.from(botId, name) : name;
  });
  return (
    <Link
      aria-current={conversation.current ? "page" : undefined}
      className={cn(
        "group/row flex w-full flex-row items-center gap-2 rounded-md px-2.5 py-2",
        conversation.current ? "bg-foreground/5" : "hover:bg-foreground/5",
      )}
      data-conversation={conversation.id}
      data-pinned={conversation.pinned ? "" : undefined}
      params={{ channelId: conversation.id }}
      to={group ? "/group/$channelId" : "/channel/$channelId"}
    >
      <ChannelItemContent
        emphasis={emphasis}
        name={names.join(", ") || "A Bot"}
        participantIds={conversation.botIds}
        pinned={conversation.pinned}
        title={conversation.title}
        view="detailed"
        {...(conversation.lastMessageAt
          ? { lastMessageAt: relativeTimeShort(conversation.lastMessageAt) }
          : {})}
      />
    </Link>
  );
}

/** A conversation's first Bot as the one rule names it, from the tool's ids and names; none without a name. */
function shownLead(
  listed: BotNaming,
  botId: string | undefined,
  name: string | undefined,
): { name: string; checks: boolean } | null {
  if (name === undefined) return null;
  if (botId === undefined) return { name, checks: false };
  const shown = listed.shown({ id: botId, name });
  return { name: shown.name, checks: shown.checks };
}

/** Pinned first, as the sidebar lifts them, and otherwise in the server's order (newest first). */
function pinnedFirst(conversations: readonly Listed[]): Listed[] {
  return [
    ...conversations.filter((one) => one.pinned),
    ...conversations.filter((one) => !one.pinned),
  ];
}

function listTitle({ bot, search, driver }: ListFilters): string {
  // Narrowed by who leads them: the person's subthreads, as their list of subthreads has them.
  if (driver && bot && search)
    return `Subthreads with ${bot} about "${search}"`;
  if (driver && bot) return `Your subthreads with ${bot}`;
  if (driver && search) return `Subthreads that mention "${search}"`;
  if (driver) return "Your subthreads";
  if (bot && search) return `Conversations with ${bot} about "${search}"`;
  if (bot) return `Your conversations with ${bot}`;
  if (search) return `Conversations that mention "${search}"`;
  return "Your conversations";
}

/** Each yes-or-no narrowing as the list's filter says it: what it keeps. */
const FLAG_WORDS: Record<(typeof FLAGS)[number], [yes: string, no: string]> = {
  unread: ["Unread", "Read"],
  pinned: ["Pinned", "Not pinned"],
  shared: ["Shared", "Just you and one Bot"],
  needsInput: ["Waiting on you", "Not waiting on you"],
};

/**
 * The yes-or-no narrowings the list was read with, beside the title (which says the Bot and the
 * words): one chip each, marked with what it is (`data-filter`) and which way (`data-value`).
 */
function FilterChips({ filters }: { filters: ListFilters }) {
  const used = [
    // Who leads them first, in the words of the list's own filter.
    ...(filters.driver
      ? [
          {
            flag: "driver",
            value: filters.driver,
            words:
              DRIVER_FILTER_LABEL[filters.driver === "bot" ? "bot" : "you"],
          },
        ]
      : []),
    ...FLAGS.flatMap((flag) => {
      const value = filters[flag];
      return value === undefined
        ? []
        : [
            {
              flag,
              value: String(value),
              words: FLAG_WORDS[flag][value ? 0 : 1],
            },
          ];
    }),
  ];
  if (used.length === 0) return null;
  return (
    <ul
      aria-label="Narrowed to"
      className="flex flex-wrap gap-1.5"
      data-filters=""
    >
      {used.map(({ flag, value, words }) => (
        <li
          className="inline-flex h-6 items-center gap-1 rounded-full bg-muted px-2.5 font-medium text-foreground text-xs"
          data-filter={flag}
          data-value={value}
          key={flag}
        >
          <IconFilter
            aria-hidden="true"
            className="size-3 text-muted-foreground"
          />
          {words}
        </li>
      ))}
    </ul>
  );
}

/**
 * One conversation as the new design's list draws a row: its Bot's orb, the title on one line, the
 * pin, and when it last moved. Opens the conversation; the one the Bot runs in is marked current.
 */
function DesignConversationRow({ conversation }: { conversation: Listed }) {
  const bots = useQuery(agentListQueryOptions()).data;
  const botId = conversation.botIds[0];
  const found = bots?.find((one) => one.id === botId);
  // Its Bot by the one rule: the checks across Bots have no orb and no name of the Bot's.
  const listed = useListedBot();
  const bot = found
    ? listed.shown({
        id: found.id,
        name: found.name,
        seed: found.avatarSeed,
        finish: found.finish ?? null,
      })
    : undefined;
  const group = conversation.botIds.length > 1;
  return (
    <Link
      aria-current={conversation.current ? "page" : undefined}
      className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 text-sm outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring aria-[current=page]:bg-foreground/5"
      data-conversation={conversation.id}
      data-pinned={conversation.pinned ? "" : undefined}
      params={{ channelId: conversation.id }}
      to={group ? "/group/$channelId" : "/channel/$channelId"}
    >
      <BotOrb
        finish={bot?.finish ?? null}
        name={bot?.name ?? conversation.bots[0] ?? "A Bot"}
        seed={bot?.seed || null}
        size={18}
      />
      <span className="min-w-0 flex-1 truncate" dir="auto">
        {conversation.title}
      </span>
      {conversation.pinned ? (
        <ListIcon.pin
          aria-label="Pinned"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      ) : null}
      {/* Its state, then when, as the design's rows say it ("Working · 2h"). */}
      <ConversationStateLine
        className="shrink-0 tabular-nums"
        state={conversation.state}
        when={
          conversation.lastMessageAt
            ? relativeTimeShort(conversation.lastMessageAt)
            : null
        }
      />
    </Link>
  );
}

function ConversationListCard({
  args,
  result,
  state,
  reason,
}: {
  args: Record<string, unknown>;
  result: ConversationResult | undefined;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const redesign = useRedesign();
  const conversations = pinnedFirst(result?.conversations ?? []);
  const count = conversations.length;
  // What the server says it narrowed by once answered; what was asked until then.
  const filters = result?.filters ?? listFiltersOf(args);
  const Row = redesign ? DesignConversationRow : ConversationRow;
  return (
    <SettingsReadCard
      caption={
        count === 0
          ? "None found"
          : filters.driver
            ? `${count} ${count === 1 ? "subthread" : "subthreads"}`
            : `${count} ${count === 1 ? "conversation" : "conversations"}`
      }
      icon={IconMessages}
      state={result || state !== "done" ? state : "failed"}
      title={listTitle(filters)}
      wrapTitle
      {...(reason ? { reason } : {})}
    >
      <FilterChips filters={filters} />
      {count === 0 ? (
        <NothingListed>No conversations found.</NothingListed>
      ) : (
        <CardRows className="bg-background p-1">
          <ul aria-label="Conversations" className="flex flex-col gap-0.5">
            {conversations.map((conversation) => (
              <li key={conversation.id}>
                <Row conversation={conversation} />
              </li>
            ))}
          </ul>
        </CardRows>
      )}
    </SettingsReadCard>
  );
}

/** Each person in a group, as its People list says them: "You", then who started it. */
function PeopleRows({
  people,
  label,
}: {
  people: readonly Person[];
  label: string;
}) {
  return (
    <ListRows keyOf={(person) => person.id} label={label} rows={people}>
      {(person) => (
        <Item data-person={person.email} size="sm">
          <ItemMedia>
            <PersonAvatar
              person={{ name: person.name, email: person.email, image: null }}
            />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="w-auto min-w-0">
              <span className="truncate">
                {person.you ? "You" : person.name}
              </span>
            </ItemTitle>
            <ItemDescription className="line-clamp-1 break-all">
              {person.email}
            </ItemDescription>
          </ItemContent>
          {person.creator ? (
            <ItemActions>
              <Badge>Started this group</Badge>
            </ItemActions>
          ) : null}
        </Item>
      )}
    </ListRows>
  );
}

/** A group's Bots once one is added or taken out, as People in this group lists them. */
function BotRows({ bots, label }: { bots: readonly CardBot[]; label: string }) {
  return (
    <ListRows keyOf={(bot) => bot.id} label={label} rows={bots}>
      {(bot) => (
        <Item data-bot={bot.id} size="sm">
          <ItemMedia>
            <CardBotOrb bot={bot} size={24} />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="w-auto min-w-0">
              <span className="truncate">{bot.name}</span>
            </ItemTitle>
          </ItemContent>
        </Item>
      )}
    </ListRows>
  );
}

function MembersCard({
  args,
  result,
  state,
  reason,
}: {
  args: Record<string, unknown>;
  result: ConversationResult | undefined;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const people = result?.people ?? [];
  const conversation = result?.conversation;
  const count = `${people.length} ${people.length === 1 ? "person" : "people"}`;
  return (
    <SettingsReadCard
      caption={conversation ? `${count} · ${captionOf(conversation)}` : count}
      icon={IconUsers}
      state={result || state !== "done" ? state : "failed"}
      title={
        conversation ? `People in ${conversation.title}` : askedTitle(args)
      }
      wrapTitle
      {...(reason ? { reason } : {})}
    >
      {people.length === 0 ? (
        <NothingListed>Only you are in this conversation.</NothingListed>
      ) : (
        <PeopleRows
          label={conversation ? `People in ${conversation.title}` : "People"}
          people={people}
        />
      )}
    </SettingsReadCard>
  );
}
