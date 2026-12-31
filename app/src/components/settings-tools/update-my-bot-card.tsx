import { IconRobot } from "@/components/icons";
import { useQuery } from "@tanstack/react-query";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  FinishChange,
  finishChangeOf,
  withoutFinishRow,
} from "./finish-change";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  SettingsChangeRows,
  settingsChangeOf,
} from "./settings-change-card";
import { AskedList } from "./update-my-settings-card";

/**
 * `update_my_bot`, drawn: the person asked a Bot to change one of their Bots, often itself, and this
 * is each field that moved, before and after, titled as the Bot's Setup page titles it.
 *
 * The rows are the server's (`changes` in the tool's output, from `personal-bot.ts`), the same rows
 * the approval card showed. The card is titled with the Bot's name and opens its Setup page. Before
 * it has an answer, the Bot is the one the call names, or the Bot making it when it names none.
 *
 * A Bot's finish is shown, not worded: its orb in the finish before and after (`FinishChange`), on
 * the approval card while it waits and on this card once it ran, with the other fields' rows below.
 */

type BotOutput = {
  bot?: { id?: unknown; name?: unknown; avatarSeed?: unknown };
};

/** The Bot the answer names, as `{ id, name }`, or nothing when it names none. */
function botOf(output: Record<string, unknown> | null) {
  const bot = (output as BotOutput | null)?.bot;
  return bot && typeof bot.id === "string" && typeof bot.name === "string"
    ? {
        id: bot.id,
        name: bot.name,
        ...(typeof bot.avatarSeed === "string"
          ? { avatarSeed: bot.avatarSeed }
          : {}),
      }
    : null;
}

export function UpdateMyBotCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const roster = useQuery(agentListQueryOptions());
  const answered = botOf(output);
  const askedFor = typeof args.botId === "string" ? args.botId : undefined;
  const listed = askedFor
    ? roster.data?.find((bot) => bot.id === askedFor)
    : undefined;
  const title = answered?.name ?? listed?.name ?? "Your Bot";
  const asked = Object.entries(FIELD_TITLE)
    .filter(([field]) => args[field] !== undefined)
    .map(([, label]) => label);
  const change = settingsChangeOf(output);
  // A refused or failed call changed nothing: no orbs for a finish it never got.
  const finish =
    state === "refused" || state === "failed" || state === "stopped"
      ? null
      : finishChangeOf(
          change,
          args,
          answered?.avatarSeed ?? listed?.avatarSeed,
        );
  return (
    <SettingsChangeCard
      change={change && finish ? withoutFinishRow(change) : change}
      icon={IconRobot}
      state={state}
      title={title}
      {...(finish
        ? {
            lead: <FinishChange parts={finish} proposed={state !== "done"} />,
          }
        : {})}
      {...(reason ? { reason } : {})}
      {...(answered && state === "done"
        ? {
            link: {
              to: `/bots/${encodeURIComponent(answered.id)}/setup`,
              label: "Open Setup",
            },
          }
        : {})}
    >
      {state === "running" && asked.length > 0 ? (
        <AskedList titles={asked} />
      ) : null}
    </SettingsChangeCard>
  );
}

/**
 * The approval card's body while the change waits: the summary, the finish's orbs when the finish
 * changes, and every other field's row. Without a finish, the shared rows alone, as any change.
 */
export const UpdateMyBotApproval: SettingsApprovalBody = ({ args, change }) => {
  const finish = finishChangeOf(change, args);
  const rows = finish ? withoutFinishRow(change) : change;
  return (
    <div className="flex flex-col gap-2" data-update-my-bot="approval">
      <p className="text-sm">{change.summary}</p>
      {finish ? <FinishChange parts={finish} proposed /> : null}
      <SettingsChangeRows change={rows} state="waiting" />
    </div>
  );
};

/** The fields a call can change, titled as the Bot's Setup page titles them, in its order. */
const FIELD_TITLE: Record<string, string> = {
  name: "Name",
  title: "Title",
  roleDescription: "What it does",
  instructions: "Instructions",
  defaultModel: "Default model",
  visibility: "Visibility",
  finish: "Finish",
};
