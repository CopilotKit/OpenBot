import { Link } from "@tanstack/react-router";
import type { ComponentType } from "react";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { Badge } from "@/components/gallery/frame";
import {
  IconArchive,
  IconArrowRight,
  IconArrowsVertical,
  IconHandStop,
  IconLogout,
  IconMessages,
  IconPencil,
  IconPin,
  IconPinnedOff,
  IconTrash,
  IconUserMinus,
  IconUserPlus,
  IconUsers,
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
import { relativeTimeShort } from "@/lib/relative-time";
import { useMessageListEmphasis } from "@/lib/settings/message-list";
import { cn } from "@/lib/utils";
import { AdminChangeCard, CardLabel, CardRows } from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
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

type Listed = Omit<Conversation, "group"> & { lastMessageAt: string | null };

type Person = {
  id: string;
  name: string;
  email: string;
  creator: boolean;
  you: boolean;
};

export type ConversationResult = {
  action: string;
  note?: string;
  conversation?: Conversation;
  conversations: Listed[];
  people?: Person[];
  person?: { name: string; email: string };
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
  return {
    action: output.action,
    ...(typeof output.note === "string" ? { note: output.note } : {}),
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
        },
      ];
    }),
    ...(people ? { people } : {}),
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
  const title = asText(args.title);
  switch (args.action) {
    case "rename":
      return title ? `Rename ${which} to "${title}"` : `Rename ${which}`;
    case "pin":
      return `Pin ${which}`;
    case "unpin":
      return `Unpin ${which}`;
    case "delete":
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
              ? `${conversation.bots[0] ?? "The Bot"} is driving. It reports back in your chat.`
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
        name={conversation.bots.join(", ") || "A Bot"}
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

/** Pinned first, as the sidebar lifts them, and otherwise in the server's order (newest first). */
function pinnedFirst(conversations: readonly Listed[]): Listed[] {
  return [
    ...conversations.filter((one) => one.pinned),
    ...conversations.filter((one) => !one.pinned),
  ];
}

function listTitle(args: Record<string, unknown>): string {
  const bot = asText(args.bot);
  const search = asText(args.search);
  if (bot && search) return `Conversations with ${bot} about "${search}"`;
  if (bot) return `Your conversations with ${bot}`;
  if (search) return `Conversations that mention "${search}"`;
  return "Your conversations";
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
  const conversations = pinnedFirst(result?.conversations ?? []);
  const count = conversations.length;
  return (
    <SettingsReadCard
      caption={
        count === 0
          ? "None found"
          : `${count} ${count === 1 ? "conversation" : "conversations"}`
      }
      icon={IconMessages}
      state={result || state !== "done" ? state : "failed"}
      title={listTitle(args)}
      wrapTitle
      {...(reason ? { reason } : {})}
    >
      {count === 0 ? (
        <NothingListed>No conversations found.</NothingListed>
      ) : (
        <CardRows className="bg-background p-1">
          <ul aria-label="Conversations" className="flex flex-col gap-0.5">
            {conversations.map((conversation) => (
              <li key={conversation.id}>
                <ConversationRow conversation={conversation} />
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
