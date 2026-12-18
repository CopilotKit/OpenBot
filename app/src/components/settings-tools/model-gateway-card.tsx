import { IconCpu } from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import {
  MODEL_GATEWAY_TITLE,
  modelGatewaySummary,
} from "@/components/bot-profile/model-gateway-row";
import type { ModelGateway } from "@/lib/agents/queries";
import {
  AffectedRows,
  CardLabel,
  CardRows,
  ChangeRows,
} from "./admin-card-parts";
import { BotCardFrame, type StateWords, useAskedBot } from "./bot-card-frame";
import { affectedOf, changeLinesOf } from "./bot-tool-results";
import { protectionOf } from "./governance-tool-results";
import {
  type ModelGatewayAction,
  modelGatewayActionOf,
  modelGatewayResultOf,
} from "./model-gateway-tool-results";
import { ProtectionNotice } from "./protection-badge";
import type { SettingsToolCardProps } from "./registry";
import type { SettingsChange } from "./settings-change-card";

/**
 * `manage_bot_model_gateway`, drawn as the Use this OpenBot's models row on a Bot's Setup draws it:
 * the Bot, its switch as it now stands (never pressable here), and what the switch means for its
 * next run. A change also says which way it moves protection and what it was and is now, as the
 * approval card asked. Live and after a reload, from the answer alone.
 */

const WORDS: Record<ModelGatewayAction, StateWords> = {
  read: { running: "Reading", refused: "Not read", failed: "Couldn't be read" },
  turn_on: { running: "Turning on", done: "Turned on" },
  turn_off: { running: "Turning off", done: "Turned off" },
};

/** What was done, in the past tense. */
const DONE_CAPTION: Record<ModelGatewayAction, string> = {
  read: "As the Bot's Setup shows it.",
  turn_on: "It can use this OpenBot's models from its next run.",
  turn_off: "It no longer uses this OpenBot's models.",
};

/** The Setup row, as it now stands. */
export function ModelGatewayNow({
  gateway,
  admin,
}: {
  gateway: ModelGateway;
  admin: boolean;
}) {
  return (
    <CardRows>
      <Item size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-none w-auto">
            {MODEL_GATEWAY_TITLE}
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            {modelGatewaySummary(gateway, admin)}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label={MODEL_GATEWAY_TITLE}
            checked={gateway.on}
            className="pointer-events-none"
            readOnly
            tabIndex={-1}
          />
        </ItemActions>
      </Item>
    </CardRows>
  );
}

export function ModelGatewayCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = modelGatewayResultOf(output);
  const action = result?.action ?? modelGatewayActionOf(args.action) ?? "read";
  const asked = useAskedBot(args);
  const words: StateWords = { ...WORDS[action] };
  // A read changes nothing: its badge is the switch as it stands, never "Not changed".
  if (action === "read")
    words.done = result?.gateway.inUse
      ? "In use"
      : result?.gateway.on
        ? "On"
        : "Off";
  const done = result && state === "done";
  return (
    <BotCardFrame
      bot={result?.bot ?? asked}
      caption={done ? DONE_CAPTION[result.action] : undefined}
      doneTone={
        action === "turn_off"
          ? "caution"
          : action === "read" && !result?.gateway.inUse
            ? "neutral"
            : "positive"
      }
      fallbackTitle="Your Bot"
      icon={IconCpu}
      {...(done
        ? {
            link: {
              to: result.screen.path,
              label: `Open ${result.screen.label}`,
            },
          }
        : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={words}
    >
      {done ? (
        <>
          {result.action !== "read" ? (
            <ProtectionNotice protection={result.protection} />
          ) : null}
          <ModelGatewayNow
            admin={result.action !== "read"}
            gateway={result.gateway}
          />
          {result.changes.length > 0 ? (
            <div>
              <CardLabel>What changed</CardLabel>
              <ChangeRows changes={result.changes} icon={IconCpu} />
            </div>
          ) : null}
          {result.affected ? (
            <div>
              <CardLabel>Who pays</CardLabel>
              <AffectedRows affected={result.affected} />
            </div>
          ) : null}
        </>
      ) : null}
    </BotCardFrame>
  );
}

/**
 * The approval card's body while the change waits: which way it moves protection and why, the switch
 * before and after, and who pays. It hands a key to an address somebody else runs and spends the
 * organization's money, so it asks every time.
 */
export function ModelGatewayApproval({
  change,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const lines = changeLinesOf(change.changes);
  const affected = affectedOf(change.affected);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      <ProtectionNotice protection={protectionOf(change.protection)} />
      {lines.length > 0 ? <ChangeRows changes={lines} icon={IconCpu} /> : null}
      {affected ? (
        <div>
          <CardLabel>Who pays</CardLabel>
          <AffectedRows affected={affected} />
        </div>
      ) : null}
    </div>
  );
}
