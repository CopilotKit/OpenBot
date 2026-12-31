import type { ComponentType } from "react";
import {
  IconEye,
  IconLock,
  IconMessages,
  IconSchool,
  IconUsers,
  IconUsersGroup,
  IconUser,
} from "@/components/icons";
import { Badge as UiBadge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { statusFill } from "@/components/ui/status-tint";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import {
  memberRowWords,
  sharingChangedWords,
} from "@/lib/bot-admin/viewer-words";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  AffectedRows,
  CardLabel,
  CardRows,
  ChangeRows,
} from "./admin-card-parts";
import type { ChangeLine } from "./admin-tool-results";
import { useBotFinishes } from "@/components/chief-of-staff/coverage-rows";
import { BotCardFrame, type StateWords, useAskedBot } from "./bot-card-frame";
import {
  type BotSharedConversationsResult,
  botSharedConversationsResultOf,
  learningSaid,
  levelSaid,
  type ManageBotSharingResult,
  manageBotSharingResultOf,
  principalChangeLines,
  principalSharing,
  SELF_GRANTED,
  type SharedConversationRead,
  type SharingRead,
  sharingChangeLines,
  sharingOf,
} from "./bot-sharing-tool-results";
import { affectedOf, changeLinesOf } from "./bot-tool-results";
import type { SettingsToolCardProps } from "./registry";
import type { SettingsChange } from "./settings-change-card";

/**
 * Bot Admin's sharing in chat: `manage_bot_sharing` drawn as the Bot's two sharing cards draw it
 * (Share conversations and Share learning, each a switch with what it is set to), and
 * `bot_shared_conversations` as the Bot's Shared conversations list. Stacked for the chat column,
 * and drawn from the answer alone, so the same live and after a reload.
 */

type Action = "read" | "update" | "set_for";

const SHARING_WORDS: Record<Action, StateWords> = {
  read: {
    running: "Reading",
    refused: "Not read",
    failed: "Couldn't be read",
  },
  update: { running: "Changing", done: "Changed" },
  set_for: { running: "Changing", done: "Changed" },
};

const actionOf = (value: unknown): Action | undefined =>
  value === "read" || value === "update" || value === "set_for"
    ? value
    : undefined;

const botPage = (botId: string) => `/bots/${encodeURIComponent(botId)}`;

/** One sharing card as a row: its icon tile, its name and line, and its switch, never pressable. */
function SwitchRow({
  icon: Icon,
  title,
  line,
  on,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  line: string;
  on: boolean;
}) {
  return (
    <Item size="sm">
      <ItemMedia
        className={
          on
            ? "rounded-md bg-primary/10 text-primary"
            : "rounded-md bg-background text-muted-foreground"
        }
        variant="icon"
      >
        <Icon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription className="line-clamp-none">{line}</ItemDescription>
      </ItemContent>
      <Switch
        aria-label={title}
        checked={on}
        className="pointer-events-none shrink-0"
        readOnly
        tabIndex={-1}
      />
    </Item>
  );
}

/** The two cards as they now stand. */
export function SharingRows({ sharing }: { sharing: SharingRead }) {
  const conversations = sharing.shareConversations
    ? sharing.conversationAudience === "some"
      ? "Only some people and teams can see conversations."
      : `Everyone with access can ${levelSaid(sharing.defaultConversationLevel)}.`
    : "Off. Each person’s conversations stay their own.";
  const learning = sharing.shareLearning
    ? `Teachers: ${sharing.defaultLearning.teaches ? "everyone with access" : "only some"}. Beneficiaries: ${sharing.defaultLearning.benefits ? "everyone with access" : "only some"}.`
    : "Off. It learns separately for each person.";
  return (
    <CardRows>
      <SwitchRow
        icon={IconMessages}
        line={conversations}
        on={sharing.shareConversations}
        title="Share conversations"
      />
      <Separator />
      <SwitchRow
        icon={IconSchool}
        line={learning}
        on={sharing.shareLearning}
        title="Share learning"
      />
    </CardRows>
  );
}

/** Someone's sharing as their row: a circle for a person, a rounded square for a team. */
function PrincipalRow({
  principal,
  sharing,
}: {
  principal: { type: string; id: string; name: string };
  sharing: SharingRead;
}) {
  const now = principalSharing(sharing, principal);
  const viewerId = useViewerId();
  const Mark = principal.type === "team" ? IconUsersGroup : IconUser;
  return (
    <CardRows>
      <Item size="sm">
        <ItemMedia
          className={
            principal.type === "team"
              ? "rounded-md bg-background"
              : "rounded-full bg-background"
          }
          variant="icon"
        >
          <Mark />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>
            {memberRowWords({ principal, name: principal.name }, viewerId)}
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            {`Shared conversations: ${sharing.shareConversations ? now.level : "Off for this Bot"}. Learning: ${sharing.shareLearning ? learningSaid(now.learning) : "Off for this Bot"}.`}
          </ItemDescription>
        </ItemContent>
      </Item>
    </CardRows>
  );
}

function SelfGranted() {
  return (
    <p
      className={cn(
        "rounded-md px-3 py-2 text-foreground text-xs",
        statusFill.warning,
      )}
      data-slot="self-granted"
      role="note"
    >
      {SELF_GRANTED}
    </p>
  );
}

function changedLines(result: ManageBotSharingResult): ChangeLine[] {
  if (result.action === "update")
    return sharingChangeLines(result.before, result.sharing);
  if (result.action === "set_for")
    return principalChangeLines(
      result.before,
      result.sharing,
      result.principal,
    );
  return [];
}

export function ManageBotSharingCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = manageBotSharingResultOf(output);
  const action = result?.action ?? actionOf(args.action) ?? "read";
  const asked = useAskedBot(args);
  const finishes = useBotFinishes();
  const bot = result
    ? {
        id: result.bot.id,
        name: result.bot.name,
        avatarSeed: result.bot.id,
        finish: finishes?.get(result.bot.id) ?? null,
      }
    : asked;
  const words: StateWords = { ...SHARING_WORDS[action] };
  if (action === "read" && result)
    words.done =
      result.sharing.shareConversations || result.sharing.shareLearning
        ? "Sharing on"
        : "Sharing off";
  const lines = result ? changedLines(result) : [];
  const done = result !== null && state === "done";
  const viewerId = useViewerId();
  return (
    <BotCardFrame
      bot={bot}
      caption={
        done
          ? action === "read"
            ? "How its conversations and what it learns are shared."
            : action === "set_for" && result.action === "set_for"
              ? sharingChangedWords(result.principal, viewerId)
              : "Its sharing, changed."
          : undefined
      }
      doneTone={action === "read" ? "neutral" : "positive"}
      fallbackTitle="Bot sharing"
      icon={IconUsers}
      {...(done
        ? {
            link: {
              to: `${botPage(result.bot.id)}#sharing`,
              label: "Open sharing",
            },
          }
        : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={words}
    >
      {done ? (
        <>
          {lines.length > 0 ? (
            <div>
              <CardLabel>What changed</CardLabel>
              <ChangeRows changes={lines} icon={IconUsers} />
            </div>
          ) : null}
          {result.action === "set_for" ? (
            <div>
              <CardLabel>Their sharing now</CardLabel>
              <PrincipalRow
                principal={result.principal}
                sharing={result.sharing}
              />
            </div>
          ) : (
            <div>
              {result.action === "update" ? (
                <CardLabel>Sharing now</CardLabel>
              ) : null}
              <SharingRows sharing={result.sharing} />
            </div>
          )}
          {result.action !== "read" && result.selfGranted ? (
            <SelfGranted />
          ) : null}
        </>
      ) : null}
    </BotCardFrame>
  );
}

/** The approval card's body while a sharing change waits: what changes, before and after, and who it reaches. */
export function ManageBotSharingApproval({
  args,
  change,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const before = sharingOf(change.before);
  const after = sharingOf(change.after);
  const principal =
    typeof args.principal === "object" && args.principal !== null
      ? (args.principal as { type?: unknown; id?: unknown })
      : undefined;
  const drawn =
    before && after
      ? actionOf(args.action) === "set_for" && typeof principal?.id === "string"
        ? principalChangeLines(before, after, {
            type: typeof principal.type === "string" ? principal.type : "user",
            id: principal.id,
          })
        : sharingChangeLines(before, after)
      : [];
  const lines = drawn.length > 0 ? drawn : changeLinesOf(change.changes);
  const affected = affectedOf(change.affected);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {lines.length > 0 ? (
        <ChangeRows changes={lines} icon={IconUsers} />
      ) : null}
      {affected ? (
        <div>
          <CardLabel>Who it reaches</CardLabel>
          <AffectedRows affected={affected} />
        </div>
      ) : null}
    </div>
  );
}

type ConversationsAction = "list" | "join" | "set_private";

const CONVERSATION_WORDS: Record<ConversationsAction, StateWords> = {
  list: { running: "Reading", refused: "Not read", failed: "Couldn't be read" },
  join: { running: "Joining", done: "Joined" },
  set_private: { running: "Changing", done: "Changed" },
};

const conversationsActionOf = (
  value: unknown,
): ConversationsAction | undefined =>
  value === "list" || value === "join" || value === "set_private"
    ? value
    : undefined;

const readOnly = (access: string) => access !== "read_reply";

function ConversationRow({
  title,
  line,
  icon: Icon,
  access,
}: {
  title: string;
  line: string;
  icon: ComponentType<{ className?: string }>;
  access?: string;
}) {
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="gap-2">
          <span className="truncate">{title}</span>
          {access !== undefined && readOnly(access) ? (
            <UiBadge variant="muted">
              <IconEye data-icon="inline-start" />
              Read only
            </UiBadge>
          ) : null}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">{line}</ItemDescription>
      </ItemContent>
    </Item>
  );
}

function listedLine(row: SharedConversationRead): string {
  const starter = row.startedBy.name ?? "Someone";
  const when = row.lastMessageAt ? ` · ${relativeTime(row.lastMessageAt)}` : "";
  return `Started by ${starter}${when}${row.joined ? " · You’re in it" : ""}`;
}

function ConversationsBody({
  result,
}: {
  result: BotSharedConversationsResult;
}) {
  if (result.action === "list")
    return result.conversations.length === 0 ? (
      <p className="text-muted-foreground text-sm">
        {`No conversations with ${result.bot.name} are shared with you.`}
      </p>
    ) : (
      <CardRows>
        {result.conversations.map((row, index) => (
          <div key={row.id}>
            {index > 0 ? <Separator /> : null}
            <ConversationRow
              access={row.access}
              icon={IconMessages}
              line={listedLine(row)}
              title={row.title}
            />
          </div>
        ))}
      </CardRows>
    );
  if (result.action === "join")
    return (
      <CardRows>
        <ConversationRow
          access={result.access}
          icon={IconMessages}
          line={
            readOnly(result.access)
              ? "You can read it, but not post in it."
              : "You can read it and join in."
          }
          title={result.title}
        />
      </CardRows>
    );
  return (
    <CardRows>
      <ConversationRow
        icon={result.audience.private ? IconLock : IconUsers}
        line={
          result.audience.private
            ? "Private. Only the people in it can see it."
            : "Shared with the people who use its Bot."
        }
        title={result.title}
      />
    </CardRows>
  );
}

export function BotSharedConversationsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = botSharedConversationsResultOf(output);
  const action = result?.action ?? conversationsActionOf(args.action) ?? "list";
  const asked = useAskedBot(args);
  const finishes = useBotFinishes();
  const done = result !== null && state === "done";
  const words: StateWords = { ...CONVERSATION_WORDS[action] };
  if (result?.action === "list")
    words.done = `${result.conversations.length} shared`;
  if (result?.action === "set_private")
    words.done = result.audience.private ? "Private" : "Shared";
  const bot =
    result?.action === "list"
      ? {
          id: result.bot.id,
          name: result.bot.name,
          avatarSeed: result.bot.id,
          finish: finishes?.get(result.bot.id) ?? null,
        }
      : asked;
  const link = !done
    ? undefined
    : result.action === "list"
      ? {
          to: `${botPage(result.bot.id)}#shared-conversations`,
          label: "Open shared conversations",
        }
      : {
          to: `/group/${encodeURIComponent(result.conversationId)}`,
          label: "Open conversation",
        };
  return (
    <BotCardFrame
      bot={bot}
      caption={
        done
          ? result.action === "list"
            ? "Conversations with it that are shared with you."
            : result.action === "join"
              ? "You’re in this conversation now."
              : result.audience.private
                ? "Kept private."
                : "Shared again."
          : undefined
      }
      doneTone={
        result?.action === "set_private" && result.audience.private
          ? "neutral"
          : "positive"
      }
      fallbackTitle={
        result && result.action !== "list"
          ? result.title
          : "Shared conversations"
      }
      icon={result?.action === "set_private" ? IconLock : IconMessages}
      {...(link ? { link } : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={words}
    >
      {done ? <ConversationsBody result={result} /> : null}
    </BotCardFrame>
  );
}
