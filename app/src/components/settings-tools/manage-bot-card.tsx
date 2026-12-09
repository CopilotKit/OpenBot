import type { ComponentType } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  IconArrowsExchange,
  IconCopy,
  IconEyeOff,
  IconLayoutGrid,
  IconPin,
  IconPlayerPause,
  IconPlayerPlay,
  IconRefresh,
  IconRobot,
  IconSparkles,
  IconTrash,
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
import { Switch } from "@/components/ui/switch";
import {
  AffectedRows,
  CardLabel,
  CardRows,
  ChangeRows,
} from "./admin-card-parts";
import { BotCardFrame, type StateWords, useAskedBot } from "./bot-card-frame";
import { FromTemplateBody, TemplateList } from "./bot-template-parts";
import {
  affectedOf,
  changeLinesOf,
  type ManageBotAction,
  type ManageBotResult,
  manageBotResultOf,
  placedSkillsOf,
  templateOf,
} from "./bot-tool-results";
import {
  isProactivityAction,
  PROACTIVITY_LOOK,
  ProactivityApproval,
  ProactivityDone,
  proactivityCaption,
} from "./manage-bot-proactivity";
import type { SettingsToolCardProps } from "./registry";
import { openScreen } from "./screen-link";
import type { SettingsChange } from "./settings-change-card";

/**
 * `manage_bot`, drawn: what a Bot's page does to it (Manage, and Active under For you), done by
 * asking a Bot. Each action is drawn as the row it changes on the Bot page: the Pinned, Hidden and
 * Active switches as they now stand, a duplicate as the copy it made, a reset as the list of what it
 * deleted (the reset dialog's own list), a deletion as who lost the Bot, and a hand-off as the row
 * under Bots it can ask. Live and after a reload, from the tool's answer alone.
 */

/** Each action's mark, and its badge's words once done. */
const ACTIONS: Record<
  ManageBotAction,
  {
    icon: ComponentType<{ className?: string }>;
    running: string;
    done: string;
    /** Taking something away reads in the caution tone. */
    takes?: boolean;
  }
> = {
  pause: { icon: IconPlayerPause, running: "Pausing", done: "Paused" },
  resume: { icon: IconPlayerPlay, running: "Starting", done: "Active" },
  pin: { icon: IconPin, running: "Pinning", done: "Pinned" },
  unpin: { icon: IconPin, running: "Unpinning", done: "Unpinned" },
  hide: { icon: IconEyeOff, running: "Hiding", done: "Hidden" },
  unhide: { icon: IconEyeOff, running: "Showing", done: "On your list" },
  duplicate: { icon: IconCopy, running: "Copying", done: "Copied" },
  reset: {
    icon: IconRefresh,
    running: "Resetting",
    done: "Reset",
    takes: true,
  },
  delete: {
    icon: IconTrash,
    running: "Deleting",
    done: "Deleted",
    takes: true,
  },
  allow_handoff: {
    icon: IconArrowsExchange,
    running: "Changing",
    done: "Allowed",
  },
  stop_handoff: {
    icon: IconArrowsExchange,
    running: "Changing",
    done: "Stopped",
    takes: true,
  },
  ...PROACTIVITY_LOOK,
  templates: { icon: IconLayoutGrid, running: "Reading", done: "Templates" },
  from_template: { icon: IconSparkles, running: "Making", done: "Made" },
};

/** The card's title before its Bot is known, by action: what the Templates tab is about. */
function fallbackTitleOf(action: ManageBotAction | undefined): string {
  if (action === "templates") return "Templates";
  if (action === "from_template") return "New Bot";
  return "Your Bot";
}

const actionOf = (value: unknown): ManageBotAction | undefined =>
  typeof value === "string" && Object.hasOwn(ACTIONS, value)
    ? (value as ManageBotAction)
    : undefined;

/** A switch on the Bot page, drawn as it now stands. Never pressable here. */
function SwitchRow({
  title,
  description,
  on,
}: {
  title: string;
  description: string;
  on: boolean;
}) {
  return (
    <CardRows>
      <Item size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle>{title}</ItemTitle>
          <ItemDescription>{description}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label={title}
            checked={on}
            className="pointer-events-none"
            readOnly
            tabIndex={-1}
          />
        </ItemActions>
      </Item>
    </CardRows>
  );
}

/** What a reset deleted, as the Reset dialog lists it, and what it kept. */
function ResetList({
  lines,
  sharedKept,
  ownMemoriesKept,
  made,
}: {
  lines: readonly { label: string; count: number }[];
  sharedKept: number;
  ownMemoriesKept: boolean;
  made: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div>
        <CardLabel>{made ? "Deleted" : "This will delete"}</CardLabel>
        <CardRows>
          {lines.map((line, index) => (
            <div key={line.label}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconTrash />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle>{line.label}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-sm tabular-nums">
                    {line.count}
                  </span>
                </ItemActions>
              </Item>
            </div>
          ))}
        </CardRows>
      </div>
      {sharedKept > 0 ? (
        <p className="text-muted-foreground text-xs">
          {sharedKept} conversation{sharedKept === 1 ? " is" : "s are"} shared
          with other people or Bots and {sharedKept === 1 ? "was" : "were"}{" "}
          kept.
        </p>
      ) : null}
      {ownMemoriesKept ? (
        <p className="text-muted-foreground text-xs">
          Memories you told a Bot yourself are kept.
        </p>
      ) : null}
    </div>
  );
}

/** The row under Bots it can ask, as Setup draws it, with its switch as it now stands. */
function HandoffRow({
  to,
  allowed,
  handoffsOn,
}: NonNullable<ManageBotResult["handoff"]>) {
  return (
    <div className="flex flex-col gap-2">
      <div>
        <CardLabel>Bots it can ask</CardLabel>
        <CardRows>
          <Item size="sm">
            <ItemMedia>
              <AbstractAvatar name={to.name} seed={to.avatarSeed} size={28} />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>{to.name}</ItemTitle>
              <ItemDescription>
                {allowed
                  ? "Its answers appear in the same conversation."
                  : "Can't be asked for help by this Bot."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={`Let this Bot ask ${to.name}`}
                checked={allowed}
                className="pointer-events-none"
                readOnly
                tabIndex={-1}
              />
            </ItemActions>
          </Item>
        </CardRows>
      </div>
      {handoffsOn ? null : (
        <p className="text-muted-foreground text-xs">
          An admin turned off handing work between Bots. This applies once it's
          back on.
        </p>
      )}
    </div>
  );
}

/** The body of a done card: the row the action changed, as the Bot page draws it. */
function Done({ result }: { result: ManageBotResult }) {
  const { state, action } = result;
  switch (action) {
    case "pin":
    case "unpin":
      return (
        <SwitchRow
          description={
            state?.pinned
              ? "At the top of your Bots list. Only your list changes."
              : "Keep it at the top of your Bots list. Only your list changes."
          }
          on={state?.pinned ?? action === "pin"}
          title="Pinned"
        />
      );
    case "hide":
    case "unhide":
      return (
        <SwitchRow
          description={
            state?.hidden
              ? "Under Hidden on your Bots list. Only your list changes."
              : "On your Bots list. Only your list changes."
          }
          on={state?.hidden ?? action === "hide"}
          title="Hidden"
        />
      );
    case "pause":
    case "resume":
      return (
        <SwitchRow
          description={
            state?.active === false
              ? "Paused. Nothing runs for you until you turn it back on."
              : "Working for you."
          }
          on={state?.active ?? action === "resume"}
          title="Active"
        />
      );
    case "duplicate":
      return result.copy ? (
        <CardRows>
          <Item size="sm">
            <ItemMedia>
              <AbstractAvatar
                name={result.copy.name}
                seed={result.copy.avatarSeed}
                size={28}
              />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>{result.copy.name}</ItemTitle>
              <ItemDescription>
                Your copy, private to you. Its conversations and keys weren't
                copied.
              </ItemDescription>
            </ItemContent>
          </Item>
        </CardRows>
      ) : null;
    case "reset":
      return result.reset ? (
        <ResetList
          lines={result.reset.deleted}
          made
          ownMemoriesKept={result.reset.ownMemoriesKept}
          sharedKept={result.reset.sharedConversationsKept}
        />
      ) : null;
    case "delete":
      return result.affected ? (
        <div>
          <CardLabel>Who lost it</CardLabel>
          <AffectedRows affected={result.affected} />
        </div>
      ) : null;
    case "allow_handoff":
    case "stop_handoff":
      return result.handoff ? <HandoffRow {...result.handoff} /> : null;
    case "read_proactivity":
    case "teach_proactivity":
    case "rate_raised":
    case "turn_proactivity_back_on":
      return result.proactivity ? (
        <ProactivityDone action={action} shown={result.proactivity} />
      ) : null;
    case "templates":
      return result.templates && result.templates.length > 0 ? (
        <TemplateList templates={result.templates} />
      ) : null;
    case "from_template":
      return result.template && result.bot ? (
        <FromTemplateBody
          bot={result.bot}
          name={result.bot.name}
          // Only where somebody else has a list is the server's "who it reaches" said.
          personal={!result.affected}
          skills={result.skills ?? []}
          template={result.template}
        />
      ) : null;
  }
}

/**
 * What was done, in the past tense, under the Bot's name. The tool's summary is the sentence the
 * approval card asked with ("Delete Ledger for everyone. You can't undo this."), which reads wrong
 * once it is done.
 */
function doneCaption(result: ManageBotResult): string {
  const to = result.handoff?.to.name ?? "another Bot";
  switch (result.action) {
    case "pause":
      return "Paused for you.";
    case "resume":
      return "Working for you again.";
    case "pin":
      return "Pinned to the top of your Bots list.";
    case "unpin":
      return "No longer pinned on your Bots list.";
    case "hide":
      return "Hidden from your Bots list.";
    case "unhide":
      return "Back on your Bots list.";
    case "duplicate":
      return "Copied. The copy is yours, and only you can use it.";
    case "reset":
      return "Everything it had with you was deleted.";
    case "delete":
      return "Deleted for everyone.";
    case "allow_handoff":
      return `It can hand work to ${to} now.`;
    case "stop_handoff":
      return `It no longer hands work to ${to}.`;
    case "read_proactivity":
    case "teach_proactivity":
    case "rate_raised":
    case "turn_proactivity_back_on":
      return proactivityCaption(result.action, result.proactivity);
    case "templates": {
      const count = result.templates?.length ?? 0;
      return `${count} ${count === 1 ? "template" : "templates"} a new Bot can start from.`;
    }
    case "from_template":
      return result.template
        ? `Made from the ${result.template.name} template.`
        : "Made from a template.";
  }
}

export function ManageBotCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = manageBotResultOf(output);
  const action = result?.action ?? actionOf(args.action);
  const asked = useAskedBot(args);
  const look = action ? ACTIONS[action] : undefined;
  const words: StateWords = look
    ? { running: look.running, done: look.done }
    : {};
  // A read changes nothing: its badge is the Bot's proactivity as it stands, never "Not changed".
  const paused = result?.proactivity?.paused === true;
  if (action === "read_proactivity")
    Object.assign(words, {
      done: paused ? "Paused" : "On",
      refused: "Not read",
      failed: "Couldn't be read",
    });
  const link =
    result && state === "done"
      ? result.action === "duplicate" && result.copy
        ? {
            to: `/bots/${encodeURIComponent(result.copy.id)}`,
            label: `Open ${result.copy.name}`,
          }
        : { to: result.screen.path, label: openScreen(result.screen.label) }
      : undefined;
  return (
    <BotCardFrame
      bot={result?.bot ?? asked}
      caption={result && state === "done" ? doneCaption(result) : undefined}
      doneTone={
        action === "read_proactivity" && paused
          ? "caution"
          : look?.takes
            ? "caution"
            : "positive"
      }
      fallbackTitle={fallbackTitleOf(action)}
      icon={look?.icon ?? IconRobot}
      {...(link ? { link } : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={words}
    >
      {result && state === "done" ? <Done result={result} /> : null}
    </BotCardFrame>
  );
}

/**
 * The approval card's body while `manage_bot` waits: the change in a sentence, then, for a reset,
 * exactly what it deletes, and for a deletion, who loses the Bot. The server's sentence already ends
 * "You can't undo this.", the words Slack and the phone show; the card drew the same line again
 * under it, so it said it twice (found in the end-to-end check, 7 Dec 2026). Said once now.
 * Every other action is its switch's before and after, drawn as the Bot page's switch.
 */
export function ManageBotApproval({
  change,
  args,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const action = actionOf(args.action);
  const lines = changeLinesOf(change.changes);
  const affected = affectedOf(change.affected);
  const icon = action ? ACTIONS[action].icon : IconRobot;
  if (isProactivityAction(action))
    return (
      <ProactivityApproval
        action={action}
        changes={lines}
        summary={change.summary}
      />
    );
  // A new Bot from a template: the template, and the Bot it makes, as New Bot shows it filled in.
  const after =
    change.after && typeof change.after === "object"
      ? (change.after as Record<string, unknown>)
      : {};
  const template = templateOf(after.template);
  const newBot =
    after.bot && typeof after.bot === "object"
      ? (after.bot as { name?: unknown })
      : undefined;
  if (action === "from_template" && template)
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm">{change.summary}</p>
        <FromTemplateBody
          name={typeof newBot?.name === "string" ? newBot.name : template.name}
          personal={!affected}
          skills={placedSkillsOf(after.skills)}
          template={template}
        />
      </div>
    );
  if (action === "reset")
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm">{change.summary}</p>
        <ResetList
          lines={lines.map((line) => ({
            label: line.label,
            count: Number(line.before ?? 0),
          }))}
          made={false}
          ownMemoriesKept={false}
          sharedKept={0}
        />
        {affected ? (
          <p className="text-muted-foreground text-xs">{affected.summary}</p>
        ) : null}
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {lines.length > 0 ? <ChangeRows changes={lines} icon={icon} /> : null}
      {affected ? (
        <div>
          <CardLabel>
            {action === "delete" ? "Who loses it" : "Who it reaches"}
          </CardLabel>
          <AffectedRows affected={affected} />
        </div>
      ) : null}
    </div>
  );
}
