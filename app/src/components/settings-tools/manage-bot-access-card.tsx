import type { ComponentType } from "react";
import {
  IconSearch,
  IconShare,
  IconUser,
  IconUsersGroup,
} from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { accessCheckWords, rowWords } from "@/lib/bot-admin/viewer-words";
import {
  AffectedRows,
  CardLabel,
  CardRows,
  ChangeRows,
} from "./admin-card-parts";
import {
  type BotAccessAction,
  type BotAccessCheckResult,
  type BotAccessResult,
  botAccessActionOf,
  botAccessResultOf,
} from "./bot-access-tool-results";
import { BotCardFrame, type StateWords, useAskedBot } from "./bot-card-frame";
import { affectedOf, changeLinesOf } from "./bot-tool-results";
import type { SettingsToolCardProps } from "./registry";
import type { SettingsChange } from "./settings-change-card";

/**
 * `manage_bot_access` (Bot Admin), drawn as the Bot's Sharing tab draws it: its owner, who it is
 * shared with and as what, and for a check every way it reaches one person and the result. Live and
 * after a reload, from the answer alone.
 */

const ACTIONS: Record<
  BotAccessAction,
  {
    icon: ComponentType<{ className?: string }>;
    running: string;
    done: string;
    caption: string;
    takes?: boolean;
  }
> = {
  read: {
    icon: IconShare,
    running: "Reading",
    done: "Shared with",
    caption: "Who it's shared with, as Sharing shows it.",
  },
  check: {
    icon: IconSearch,
    running: "Checking",
    done: "Checked",
    caption: "Every way it reaches them. The most permissive wins.",
  },
  grant: {
    icon: IconShare,
    running: "Sharing",
    done: "Shared",
    caption: "Shared. Here's who has it now.",
  },
  remove: {
    icon: IconShare,
    running: "Removing",
    done: "Access removed",
    caption: "Access removed. Here's who has it now.",
    takes: true,
  },
  transfer: {
    icon: IconUser,
    running: "Changing owner",
    done: "New owner",
    caption: "It has a new owner. The old owner stays on as a Bot admin.",
  },
};

const ROLE_WORDS: Record<string, string> = {
  owner: "Owner",
  bot_admin: "Bot admin",
  user: "User",
};

const roleWords = (role: string | null) =>
  role === null ? "No access" : (ROLE_WORDS[role] ?? "User");

const SOURCE_WORDS: Record<string, string> = {
  owner: "Owner",
  team_member: "Team member",
  shared_directly: "Shared directly",
  everyone: "Open to everyone",
};

/**
 * The owner, then each person and team it is shared with, then the ones it is published to, then
 * everyone if it is open to the whole organization. Each is listed once.
 */
function SharedWithNow({ result }: { result: BotAccessResult }) {
  const viewerId = useViewerId();
  const listed = new Set([
    ...(result.owner ? [`user:${result.owner.id}`] : []),
    ...result.sharedWith.map((row) => `${row.type}:${row.id}`),
  ]);
  const rows = [
    ...(result.owner
      ? [
          {
            key: `owner:${result.owner.id}`,
            team: false,
            name: rowWords(result.owner, viewerId),
            role: "Owner",
          },
        ]
      : []),
    ...result.sharedWith.map((row) => ({
      key: `${row.type}:${row.id}`,
      team: row.type === "team",
      name: row.type === "team" ? row.name : rowWords(row, viewerId),
      role: roleWords(row.role),
    })),
    ...result.publishedTo
      .filter((row) => !listed.has(`${row.type}:${row.id}`))
      .map((row) => ({
        key: `published:${row.type}:${row.id}`,
        team: row.type !== "user",
        name: row.type === "user" ? rowWords(row, viewerId) : row.name,
        role: "User",
      })),
    ...(result.openToEveryone
      ? [
          {
            key: "everyone",
            team: true,
            name: "Everyone in the organization",
            role: "User",
          },
        ]
      : []),
  ];
  return (
    <div>
      <CardLabel>Shared with</CardLabel>
      <CardRows>
        {rows.map((row, index) => (
          <div key={row.key}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemMedia variant="icon">
                {row.team ? <IconUsersGroup /> : <IconUser />}
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="w-auto [overflow-wrap:anywhere]">
                  {row.name}
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm">
                  {row.role}
                </span>
              </ItemActions>
            </Item>
          </div>
        ))}
      </CardRows>
    </div>
  );
}

/** Each way it reaches one person, and the result; or that it isn't shared with them. */
function CheckNow({ check }: { check: BotAccessCheckResult }) {
  const words = accessCheckWords(
    { id: check.userId, name: check.name },
    useViewerId(),
  );
  return (
    <div>
      <CardLabel>{words.region}</CardLabel>
      <CardRows>
        {check.role === null || check.sources.length === 0 ? (
          <Item size="sm">
            <ItemContent>
              <ItemTitle>{words.notShared}</ItemTitle>
            </ItemContent>
          </Item>
        ) : (
          <>
            {check.sources.map((via, index) => (
              <div key={`${via.source}:${via.team?.id ?? index}`}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-auto [overflow-wrap:anywhere]">
                      {via.source === "team_member"
                        ? (via.team?.name ?? "A group")
                        : via.source === "everyone"
                          ? "Everyone in the organization"
                          : words.person}
                    </ItemTitle>
                    <ItemDescription>
                      {SOURCE_WORDS[via.source] ?? "Shared directly"}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-muted-foreground text-sm">
                      {roleWords(via.role)}
                    </span>
                  </ItemActions>
                </Item>
              </div>
            ))}
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{words.result}</ItemTitle>
                <ItemDescription>Most permissive wins</ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="font-medium text-sm">
                  {roleWords(check.role)}
                </span>
              </ItemActions>
            </Item>
          </>
        )}
      </CardRows>
    </div>
  );
}

export function ManageBotAccessCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = botAccessResultOf(output);
  const action = result?.action ?? botAccessActionOf(args.action) ?? "read";
  const asked = useAskedBot(args);
  const look = ACTIONS[action];
  const words: StateWords = { running: look.running, done: look.done };
  if (action === "read" || action === "check")
    Object.assign(words, { refused: "Not read", failed: "Couldn't be read" });
  const done = result && state === "done";
  return (
    <BotCardFrame
      bot={result?.bot ?? asked}
      caption={done ? look.caption : undefined}
      doneTone={
        action === "read" || action === "check"
          ? "neutral"
          : look.takes
            ? "caution"
            : "positive"
      }
      fallbackTitle="Your Bot"
      icon={look.icon}
      {...(done
        ? { link: { to: result.screen.path, label: "Open Sharing" } }
        : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={words}
    >
      {done ? (
        result.action === "check" && result.check ? (
          <CheckNow check={result.check} />
        ) : (
          <SharedWithNow result={result} />
        )
      ) : null}
    </BotCardFrame>
  );
}

/** The approval card's body: the change before and after, and who gains or loses the Bot. */
export function ManageBotAccessApproval({
  change,
  args,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const action = botAccessActionOf(args.action);
  const lines = changeLinesOf(change.changes);
  const affected = affectedOf(change.affected);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {lines.length > 0 ? (
        <ChangeRows
          changes={lines}
          icon={action === "transfer" ? IconUser : IconShare}
        />
      ) : null}
      {affected ? (
        <div>
          <CardLabel>
            {action === "remove" ? "Who loses it" : "Who it reaches"}
          </CardLabel>
          <AffectedRows affected={affected} />
        </div>
      ) : null}
    </div>
  );
}
