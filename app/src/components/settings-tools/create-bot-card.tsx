import { IconLock, IconRobot, IconUsers } from "@/components/icons";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { statusInk } from "@/components/ui/status-tint";
import { cn } from "@/lib/utils";
import { CardLabel, CardRows } from "./admin-card-parts";
import { BotCardFrame } from "./bot-card-frame";
import { type BotRef, botRefOf, changeLinesOf } from "./bot-tool-results";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import { openScreen } from "./screen-link";

/**
 * `create_bot`, drawn: the New Bot sheet, done by asking any Bot. While it waits, the person sees the
 * Bot it would make (its name, what runs it, who can see it) and the whole of its instructions, since
 * those are what it is told on every turn. Once made, the card is the new Bot as the app draws one:
 * its avatar and name in the header, "Powered by OpenBot" under it, who can see it, its instructions,
 * and a link to its page. Live and after a reload, from the call's arguments and its answer alone.
 *
 * Shaped as the leading assistants confirm a new custom assistant: Gemini shows the new Gem with a
 * way straight into it once it is saved, ChatGPT's GPT builder ends on the GPT and its link.
 */

type Visibility = "private" | "public";

/** The Bot a call makes or would make, as its answer or its preview says. */
type PlannedBot = {
  name: string;
  instructions: string;
  visibility: Visibility;
  runsOn: string;
  /** The team edition says who can see a Bot; the personal edition has one person and doesn't. */
  shared: boolean;
  /** The sentence the server says who it reaches in, in the team edition. */
  affected: string;
};

type CreateBotResult = PlannedBot & {
  bot: BotRef | undefined;
  screen: { label: string; path: string };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const visibilityOf = (value: unknown): Visibility =>
  value === "public" ? "public" : "private";

/** Whether the change has a "Who can see it" row: the team edition's, never the personal one's. */
function saysWhoCanSee(changes: unknown, affected: unknown): boolean {
  return (
    changeLinesOf(changes).some((line) => line.label === "Who can see it") ||
    Boolean(text(affected))
  );
}

/** What `create_bot` answered with, or undefined when the answer isn't one. */
function createBotResultOf(value: unknown): CreateBotResult | undefined {
  if (!isRecord(value) || value.kind !== "bot" || value.action !== "create")
    return undefined;
  const bot = botRefOf(value.bot);
  const name = text(value.name) || bot?.name || "";
  if (!name) return undefined;
  const screen = isRecord(value.screen) ? value.screen : {};
  const path = text(screen.path);
  return {
    bot,
    name,
    instructions: text(value.instructions),
    visibility: visibilityOf(value.visibility),
    runsOn: text(value.runsOn) || "OpenBot",
    shared: saysWhoCanSee(value.changes, value.affected),
    affected: text(value.affected),
    screen: path.startsWith("/")
      ? { label: text(screen.label) || name, path }
      : bot
        ? { label: name, path: `/bots/${encodeURIComponent(bot.id)}` }
        : { label: "Bots", path: "/bots" },
  };
}

/** The Bot a preview would make (`change.after.bot`), or undefined. */
function plannedBotOf(change: {
  after?: unknown;
  changes?: unknown;
  affected?: unknown;
}): PlannedBot | undefined {
  const after = isRecord(change.after) ? change.after.bot : undefined;
  if (!isRecord(after) || !text(after.name)) return undefined;
  return {
    name: text(after.name),
    instructions: text(after.instructions),
    visibility: visibilityOf(after.visibility),
    runsOn: text(after.runsOn) || "OpenBot",
    shared: saysWhoCanSee(change.changes, change.affected),
    affected: typeof change.affected === "string" ? change.affected.trim() : "",
  };
}

/** Who can see it, as the New Bot sheet offers it: Private with a lock, Public with people. */
const VISIBILITY: Record<
  Visibility,
  { title: string; icon: typeof IconLock; description: string }
> = {
  private: {
    title: "Private",
    icon: IconLock,
    description: "Only you can see it and talk to it.",
  },
  public: {
    title: "Public",
    icon: IconUsers,
    description: "Everyone in the organization can see it and use it.",
  },
};

/**
 * Who can see it, as a row. Public reaches everyone in the organization, so its tile is marked in
 * `warning`, as every card marks a change that reaches further than the person (`Reach`).
 */
function WhoCanSee({
  visibility,
  affected,
}: {
  visibility: Visibility;
  affected: string;
}) {
  const look = VISIBILITY[visibility];
  const Icon = look.icon;
  return (
    <div data-section="Who can see it">
      <CardLabel>Who can see it</CardLabel>
      <CardRows>
        <Item data-visibility={visibility} size="sm">
          <ItemMedia
            className={cn(
              visibility === "public" &&
                cn(statusInk.warning, "ring-warning/30"),
            )}
            variant="icon"
          >
            <Icon />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="w-auto">{look.title}</ItemTitle>
            <ItemDescription className="line-clamp-none text-pretty">
              {affected || look.description}
            </ItemDescription>
          </ItemContent>
        </Item>
      </CardRows>
    </div>
  );
}

/**
 * Its instructions. Clamped on the card once the Bot is made, where its page holds the whole text;
 * scrolled, never clamped, while it waits, since a person can't agree to instructions they weren't
 * shown (the same rule `ProposedBotCard` keeps).
 */
function Instructions({
  instructions,
  whole,
}: {
  instructions: string;
  whole: boolean;
}) {
  if (!instructions) return null;
  return (
    <div data-section="Instructions">
      <CardLabel>Instructions</CardLabel>
      {/* The clamp is on the words, inside the box's padding, so no cut line shows under it. */}
      <div
        className={cn(
          "rounded-lg border border-border bg-muted px-3 py-2.5 text-sm",
          whole && "max-h-56 overflow-y-auto",
        )}
      >
        <p
          className={cn(
            "whitespace-pre-line break-words",
            !whole && "line-clamp-4",
          )}
          data-instructions
        >
          {instructions}
        </p>
      </div>
    </div>
  );
}

/** What the card says under the Bot's name once it is made: what runs it, as the Bot page says. */
const poweredBy = (runsOn: string) => `Powered by ${runsOn}`;

export function CreateBotCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = createBotResultOf(output);
  const asked = text(args.name);
  const made = state === "done" && result;
  return (
    <BotCardFrame
      bot={made ? (result.bot ?? null) : null}
      caption={
        made
          ? poweredBy(result.runsOn)
          : state === "running"
            ? "Making a new Bot"
            : undefined
      }
      fallbackTitle={result?.name || asked || "A new Bot"}
      icon={IconRobot}
      {...(made
        ? {
            link: {
              to: result.screen.path,
              label: result.bot
                ? `Open ${result.name}`
                : openScreen(result.screen.label),
            },
          }
        : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={{
        running: "Creating",
        done: "Created",
        refused: "Not created",
      }}
    >
      {made ? (
        <div className="flex flex-col gap-3" data-create-bot="done">
          <Instructions instructions={result.instructions} whole={false} />
          {result.shared ? (
            <WhoCanSee
              affected={result.affected}
              visibility={result.visibility}
            />
          ) : null}
        </div>
      ) : null}
    </BotCardFrame>
  );
}

/**
 * The approval card's body while `create_bot` waits: the Bot as it would be listed (no avatar yet: it
 * is drawn once the Bot exists), its whole instructions, and who can see it. The server's sentence
 * ("Make a new Bot, CEO talks. It's private to you until you share it.") is not drawn: the card's
 * header already asks the first half and the Who can see it row says the second, so it read twice
 * (found looking at the card, 9 Dec 2026). Slack and the phone still show it.
 */
export const CreateBotApproval: SettingsApprovalBody = ({ args, change }) => {
  const planned = plannedBotOf(change);
  const name = planned?.name || text(args.name) || "A new Bot";
  const runsOn = planned?.runsOn ?? "OpenBot";
  return (
    <div className="flex flex-col gap-3" data-create-bot="approval">
      <CardRows>
        <Item data-bot={name} size="sm">
          <ItemMedia variant="icon">
            <IconRobot />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="w-auto min-w-0">
              <span className="truncate">{name}</span>
            </ItemTitle>
            <ItemDescription>{poweredBy(runsOn)}</ItemDescription>
          </ItemContent>
        </Item>
      </CardRows>
      <Instructions
        instructions={planned?.instructions || text(args.instructions)}
        whole
      />
      {planned?.shared ? (
        <WhoCanSee
          affected={planned.affected}
          visibility={planned.visibility}
        />
      ) : null}
    </div>
  );
};
