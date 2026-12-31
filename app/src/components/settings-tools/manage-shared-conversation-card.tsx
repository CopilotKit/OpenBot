import { Link } from "@tanstack/react-router";
import type { ComponentType } from "react";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  IconCircleCheck,
  IconCrown,
  IconHandStop,
  IconMessagePlus,
  IconMessageQuestion,
  IconPlayerStop,
  IconRobot,
  IconShieldCheck,
  IconUserMinus,
  IconUserPlus,
  IconUsers,
} from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { PersonFace } from "@/components/shared-chat/person-face";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { useRedesign } from "@/lib/deployment/queries";
import { AdminChangeCard, CardLabel, CardRows } from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
import { type CardBot, CardBotOrb, cardBotOf, namedBotOf } from "./card-bot";
import { ListRows, OrgChangeBody } from "./organization-card-parts";
import { type SettingsToolCardProps, spokenName } from "./registry";

/**
 * `manage_shared_conversation`: what a Bot does in a shared conversation for the person it acts as.
 * Start one, add or take out a person (somebody who hasn't joined the organization yet as pending) or
 * a Bot, make someone else the owner (the card then shows who owns it now and that the one before may
 * leave), and, for the person who asked a Bot only, stop its
 * reply, answer its question or allow or deny what it waits on. Each is the card every settings
 * change leaves: the server's summary, change rows and who it reaches, and once made, what is true
 * now, drawn as the conversation draws it (its people with their pictures, its Bots with their orbs,
 * the conversation opening it). A refusal is the server's own sentence, under the call's title.
 *
 * Drawn from the tool's arguments and structured output alone, so it is the same live and after a
 * reload, and for a Bot connected over AG-UI as for a built-in one. Stacked for the chat column. A
 * person added before they signed in says they haven't signed in yet. In the new design its people
 * wear the initials faces of the conversation's People panel, and the card's primitives its tokens.
 */

/**
 * pending: added before they joined the organization, and joins when they first sign in.
 * owner: the person who decides who is in it.
 */
type Person = {
  id: string;
  name: string;
  email: string;
  pending?: boolean;
  owner?: boolean;
};
/** A Bot, with its seed and saved finish where the server sends them (`card-bot.tsx`). */
type Bot = CardBot;
type Conversation = {
  id: string;
  title: string;
  botIds: string[];
  bots: string[];
  people: Person[];
};

export type SharedConversationResult = {
  action: string;
  conversation?: Conversation;
  person?: Person;
  /** For make_owner: who owned it before. */
  previousOwner?: Person;
  people?: Person[];
  bot?: Bot;
  bots?: Bot[];
  /** Each names its Bot (`bot`: its id, name, seed and saved finish, as `botId`, `botName`, ...). */
  stopped?: { messageId: string; botId: string; botName: string; bot: Bot };
  question?: {
    id: string;
    botId: string;
    botName: string;
    bot: Bot;
    question: string;
  };
  answered?: boolean;
  approval?: {
    id: string;
    botId: string;
    botName: string;
    bot: Bot;
    summary: string;
    status: string;
  };
  change?: ChangeView;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];

function personOf(value: unknown): Person | undefined {
  if (!isObject(value) || !text(value.email)) return undefined;
  return {
    id: text(value.id) || text(value.email),
    name: text(value.name) || text(value.email),
    email: text(value.email),
    // A status this app doesn't know reads as a member, as the API says.
    ...(value.status === "pending" ? { pending: true } : {}),
    ...(value.owner === true ? { owner: true } : {}),
  };
}

function botOf(value: unknown): Bot | undefined {
  if (!isObject(value) || !text(value.id)) return undefined;
  return cardBotOf({
    ...value,
    id: text(value.id),
    name: text(value.name) || "A Bot",
  });
}

/** The Bot something names (`botId`, `botName`, `botAvatarSeed`, `botFinish`), named `fallback`. */
function namedBot(value: Record<string, unknown>, fallback: string): Bot {
  const botName = text(value.botName) || fallback;
  return (
    namedBotOf({ ...value, botId: text(value.botId), botName }) ?? {
      id: text(value.botId),
      name: botName,
    }
  );
}

const listOf = <T,>(value: unknown, read: (one: unknown) => T | undefined) =>
  Array.isArray(value)
    ? value.map(read).filter((one): one is T => one !== undefined)
    : undefined;

/** The tool's output as this card reads it, or undefined when it doesn't read as one. */
export function sharedConversationResultOf(
  output: Record<string, unknown> | null,
): SharedConversationResult | undefined {
  if (!output || typeof output.action !== "string") return undefined;
  const conversation = isObject(output.conversation)
    ? {
        id: text(output.conversation.id),
        title: text(output.conversation.title) || "Shared conversation",
        botIds: strings(output.conversation.botIds),
        bots: strings(output.conversation.bots),
        people: listOf(output.conversation.people, personOf) ?? [],
      }
    : undefined;
  const people = listOf(output.people, personOf);
  const bots = listOf(output.bots, botOf);
  const person = personOf(output.person);
  const previousOwner = personOf(output.previousOwner);
  const bot = botOf(output.bot);
  const change = changeViewOf(output);
  const stopped = isObject(output.stopped)
    ? {
        messageId: text(output.stopped.messageId),
        botId: text(output.stopped.botId),
        botName: text(output.stopped.botName) || "the Bot",
        bot: namedBot(output.stopped, "the Bot"),
      }
    : undefined;
  const question = isObject(output.question)
    ? {
        id: text(output.question.id),
        botId: text(output.question.botId),
        botName: text(output.question.botName) || "The Bot",
        bot: namedBot(output.question, "The Bot"),
        question: text(output.question.question),
      }
    : undefined;
  const approval = isObject(output.approval)
    ? {
        id: text(output.approval.id),
        botId: text(output.approval.botId),
        botName: text(output.approval.botName) || "The Bot",
        bot: namedBot(output.approval, "The Bot"),
        summary: text(output.approval.summary),
        status: text(output.approval.status),
      }
    : undefined;
  return {
    action: output.action,
    ...(conversation?.id ? { conversation } : {}),
    ...(people ? { people } : {}),
    ...(bots ? { bots } : {}),
    ...(person ? { person } : {}),
    ...(previousOwner ? { previousOwner } : {}),
    ...(bot ? { bot } : {}),
    ...(stopped ? { stopped } : {}),
    ...(question ? { question } : {}),
    ...(output.answered === true ? { answered: true } : {}),
    ...(approval ? { approval } : {}),
    ...(change ? { change } : {}),
  };
}

type IconLike = ComponentType<{ className?: string }>;

const ACTION_ICONS: Record<string, IconLike> = {
  start: IconMessagePlus,
  add_person: IconUserPlus,
  remove_person: IconUserMinus,
  make_owner: IconCrown,
  // As a subthread's take over is drawn (manage-conversation-card.tsx).
  take_over: IconHandStop,
  add_bot: IconRobot,
  remove_bot: IconRobot,
  stop: IconPlayerStop,
  answer: IconMessageQuestion,
  approve: IconShieldCheck,
};

const iconOf = (action: string): IconLike => ACTION_ICONS[action] ?? IconUsers;

/** A list of names as a sentence says it. */
function listSaid(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** What a call asks for, before it has an answer: "this" conversation when none was named. */
export function askedTitle(args: Record<string, unknown>): string {
  const which = text(args.conversation)
    ? "a shared conversation"
    : "this conversation";
  // A person or Bot the call names by id is "someone", never the id.
  const person = spokenName(text(args.person));
  const bot = spokenName(text(args.bot));
  switch (args.action) {
    case "start": {
      const names = [...strings(args.bots), ...strings(args.people)]
        .map(spokenName)
        .filter((name): name is string => Boolean(name));
      return names.length > 0
        ? `Start a shared conversation with ${listSaid(names)}`
        : "Start a shared conversation";
    }
    case "add_person":
      return person ? `Add ${person} to ${which}` : `Add someone to ${which}`;
    case "remove_person":
      return person
        ? `Take ${person} out of ${which}`
        : `Take someone out of ${which}`;
    case "make_owner":
      return person
        ? `Make ${person} the owner of ${which}`
        : `Make someone the owner of ${which}`;
    // Taking it over makes the person the Bot acts for its driver.
    case "take_over":
      return `Take over ${which}`;
    case "add_bot":
      return bot ? `Add ${bot} to ${which}` : `Add a Bot to ${which}`;
    case "remove_bot":
      return bot ? `Take ${bot} out of ${which}` : `Take a Bot out of ${which}`;
    // The server's own words for these (shared-conversations-manage.ts): a reply, allowed this once.
    case "stop":
      return "Stop a Bot's reply";
    case "answer":
      return "Answer a Bot's question";
    case "approve":
      return args.decision === "deny"
        ? "Deny what a Bot is waiting on"
        : "Allow what a Bot is waiting on, this once";
    default:
      return "Shared conversation";
  }
}

export function ManageSharedConversationCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = sharedConversationResultOf(output);
  const action = result?.action || text(args.action);
  const made = state === "done" && result !== undefined;
  return (
    <AdminChangeCard
      caption={
        result?.conversation?.title ??
        (action === "start" ? "Shared conversations" : "Shared conversation")
      }
      footer={
        made ? <SharedChangeBody action={action} made result={result} /> : null
      }
      icon={iconOf(action)}
      message={reason}
      state={state}
      title={result?.change?.summary ?? askedTitle(args)}
    />
  );
}

/** What the approval card shows while it waits: the server's before and after, nothing made yet. */
export function ManageSharedConversationApproval({
  change,
  asked,
}: {
  change: unknown;
  asked: Record<string, unknown>;
}) {
  const view = changeViewOf(change);
  if (!view) return null;
  return (
    <OrgChangeBody
      change={view}
      headline
      icon={iconOf(text(asked.action))}
      made={false}
    />
  );
}

function SharedChangeBody({
  action,
  made,
  result,
}: {
  action: string;
  made: boolean;
  result: SharedConversationResult;
}) {
  const after = <AfterRows action={action} result={result} />;
  if (result.change)
    return (
      <OrgChangeBody
        after={after}
        change={result.change}
        icon={iconOf(action)}
        made={made}
      />
    );
  return after;
}

/** What is true once it is made, as the conversation itself draws it. */
function AfterRows({
  action,
  result,
}: {
  action: string;
  result: SharedConversationResult;
}) {
  const conversation = result.conversation;
  if (action === "start" && conversation)
    return (
      <div className="space-y-3">
        <div>
          <CardLabel>The new conversation</CardLabel>
          <CardRows className="bg-background p-1">
            <Link
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 hover:bg-foreground/5"
              data-conversation={conversation.id}
              params={{ channelId: conversation.id }}
              to="/group/$channelId"
            >
              <ChannelAvatar participantIds={conversation.botIds} size={22} />
              <span className="min-w-0 flex-1 truncate text-sm">
                {conversation.title}
              </span>
              <span className="shrink-0 text-muted-foreground text-xs">
                {listSaid(conversation.bots)}
              </span>
            </Link>
          </CardRows>
        </div>
        {conversation.people.length > 0 ? (
          <div>
            <CardLabel>People</CardLabel>
            <PeopleRows label="People" people={conversation.people} />
          </div>
        ) : null}
      </div>
    );
  if (
    (action === "add_person" ||
      action === "remove_person" ||
      action === "make_owner") &&
    result.people
  )
    return (
      <div className="space-y-3">
        <div>
          <CardLabel>Who's in it now</CardLabel>
          <PeopleRows
            label="People in the conversation"
            people={result.people}
          />
        </div>
        {action === "make_owner" && result.previousOwner ? (
          <OutcomeLine icon={IconCircleCheck}>
            {result.previousOwner.name} stays in it, and can leave it now.
          </OutcomeLine>
        ) : null}
      </div>
    );
  /*
   * A hand-over from a server that lists only the new owner: who owns it now, drawn as the People list
   * draws them, and who owned it before, who stays in it and may now leave.
   */
  if (action === "make_owner" && result.person)
    return (
      <div className="space-y-3">
        <div>
          <CardLabel>Owner now</CardLabel>
          <PeopleRows
            label="Owner of the conversation"
            owner={result.person.id}
            people={[result.person]}
          />
        </div>
        {result.previousOwner ? (
          <OutcomeLine icon={IconCircleCheck}>
            {result.previousOwner.name} stays in it, and can leave it now.
          </OutcomeLine>
        ) : null}
      </div>
    );
  if ((action === "add_bot" || action === "remove_bot") && result.bots)
    return (
      <div>
        <CardLabel>Bots in it now</CardLabel>
        <ListRows
          keyOf={(bot) => bot.id}
          label="Bots in the conversation"
          rows={result.bots}
        >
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
      </div>
    );
  /*
   * The asker's stop, answer and decision: the server's change rows already say what it was and
   * what it is (Answering to Stopped, the question and its answer, Waiting on you to Allowed once),
   * so the line under them says what comes of it, from the fields the server sends.
   */
  if (action === "stop" && result.stopped)
    return (
      <OutcomeLine bot={result.stopped.bot} icon={IconHandStop}>
        What {result.stopped.botName} wrote so far stays.
      </OutcomeLine>
    );
  if (action === "answer" && result.question && result.answered)
    return (
      <OutcomeLine bot={result.question.bot} icon={IconCircleCheck}>
        {result.question.botName} carries on with your answer.
      </OutcomeLine>
    );
  if (action === "approve" && result.approval) {
    const decided = decisionOf(result.approval.status);
    return decided ? (
      <OutcomeLine
        bot={result.approval.bot}
        icon={decided === "denied" ? IconHandStop : IconCircleCheck}
      >
        {decided === "denied"
          ? `Denied. ${result.approval.botName} won't do it.`
          : `Allowed once. ${result.approval.botName} carries on.`}
      </OutcomeLine>
    ) : null;
  }
  return null;
}

/**
 * Where a decided approval stands, from its status as the approvals API says it: approved, then
 * consumed and completed as the Bot carries on, or denied. Still pending (or a status this app
 * doesn't know) says nothing.
 */
function decisionOf(status: string): "allowed" | "denied" | undefined {
  if (status === "denied") return "denied";
  if (status === "approved" || status === "consumed" || status === "completed")
    return "allowed";
  return undefined;
}

/** What comes of it, beside its mark and the orb of the Bot it names, where it names one. */
function OutcomeLine({
  icon: Icon,
  bot,
  children,
}: {
  icon: IconLike;
  bot?: Bot;
  children: React.ReactNode;
}) {
  return (
    <p
      className="flex items-center gap-2 text-muted-foreground text-sm"
      role="status"
    >
      <Icon className="size-4 shrink-0" />
      {bot ? <CardBotOrb bot={bot} size={18} /> : null}
      <span>{children}</span>
    </p>
  );
}

/**
 * Each person, as the conversation's People list draws them: in the new design with the initials face
 * the panel uses, today with their picture. Someone added before they signed in says so, and the
 * owner is marked.
 */
function PeopleRows({
  people,
  label,
  owner,
}: {
  people: readonly Person[];
  label: string;
  /** The owner's id, marked on their row. */
  owner?: string;
}) {
  const redesign = useRedesign();
  return (
    <ListRows keyOf={(person) => person.id} label={label} rows={people}>
      {(person) => (
        <Item
          data-owner={person.owner || person.id === owner ? "" : undefined}
          data-pending={person.pending ? "" : undefined}
          data-person={person.email}
          size="sm"
        >
          <ItemMedia>
            {redesign ? (
              <PersonFace name={person.name} />
            ) : (
              <PersonAvatar
                person={{ name: person.name, email: person.email, image: null }}
              />
            )}
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="w-auto min-w-0">
              <span className="truncate">{person.name}</span>
            </ItemTitle>
            <ItemDescription className="line-clamp-1 break-all">
              {person.pending && person.name === person.email
                ? "Joins when they sign in"
                : person.email}
            </ItemDescription>
          </ItemContent>
          {/* The owner as the tool's output marks them, or as the hand-over names them. */}
          {person.owner || person.id === owner || person.pending ? (
            <ItemActions>
              <Badge variant="muted">
                {person.owner || person.id === owner ? "Owner" : "Pending"}
              </Badge>
            </ItemActions>
          ) : null}
        </Item>
      )}
    </ListRows>
  );
}
