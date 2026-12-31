import { useQuery } from "@tanstack/react-query";
import { IconCpu } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import {
  type ModelCatalogue,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { cn } from "@/lib/utils";
import { cardBotOf } from "./card-bot";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import { openScreen, ScreenLink } from "./screen-link";
import { SettingsChangeCard, settingsChangeOf } from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `set_bot_models`: which models people may switch to with a Bot (Bot Admin). Drawn as Allowed
 * models draws them: "All accessible models", or the models one by one, the default marked; a
 * change shows which come in and which go.
 */
type Allowed = { allowed?: string; models?: unknown };
type ModelsOutput = Allowed & {
  action?: "read" | "set";
  /** The Bot, with its seed and saved finish (null: none chosen) where the server sends them. */
  bot?: {
    id?: string;
    name?: string;
    avatarSeed?: string;
    finish?: string | null;
  };
  defaultModel?: string | null;
  chosenHere?: boolean;
  screen?: { label?: string; path?: string };
  before?: Allowed;
  after?: Allowed;
};

function namesOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === "string")
    : [];
}

/** A provider/model name as the catalogue calls it, or its model half. */
function labelOf(name: string, catalogue: ModelCatalogue | undefined) {
  const at = name.indexOf("/");
  const id = at < 0 ? name : name.slice(at + 1);
  const provider = at < 0 ? undefined : name.slice(0, at);
  const model =
    catalogue && (!provider || catalogue.provider === provider)
      ? catalogue.models.find((one) => one.id === id)
      : undefined;
  return model?.label ?? id;
}

type Line = { name: string; kind: "same" | "new" | "gone" };

/** The models before and after, as one list: each kept, added or taken away. */
export function modelLines(
  before: Allowed | undefined,
  after: Allowed,
): Line[] {
  const was =
    before?.allowed === "some" ? new Set(namesOf(before.models)) : undefined;
  const now = after.allowed === "some" ? namesOf(after.models) : [];
  const lines: Line[] = now.map((name) => ({
    name,
    kind: !was || was.has(name) ? "same" : "new",
  }));
  if (was && after.allowed === "some")
    for (const name of was)
      if (!now.includes(name)) lines.push({ name, kind: "gone" });
  return lines;
}

/** One side's choice in words: "All accessible models" or "Only these models". */
function choiceOf(allowed: Allowed | undefined) {
  return allowed?.allowed === "some"
    ? "Only these models"
    : "All accessible models";
}

function ModelList({
  before,
  after,
  defaultModel,
}: {
  before?: Allowed | undefined;
  after: Allowed;
  defaultModel?: string | null | undefined;
}) {
  const catalogue = useQuery(modelCatalogueQueryOptions());
  const lines = modelLines(before, after);
  const switched = before !== undefined && before.allowed !== after.allowed;
  return (
    <div className="flex flex-col gap-2" data-slot="bot-models">
      <p className="text-sm" data-allowed={after.allowed ?? "all"}>
        {switched ? (
          <>
            <span className="text-muted-foreground line-through decoration-1">
              {choiceOf(before)}
            </span>
            <span className="sr-only"> changes to </span>
            <span aria-hidden className="px-1.5 text-muted-foreground">
              →
            </span>
          </>
        ) : null}
        <span className="font-medium">{choiceOf(after)}</span>
      </p>
      {lines.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
          {lines.map((line) => (
            <li
              className={cn(
                "flex min-h-9 items-center justify-between gap-3 px-3 py-1.5 text-sm",
                line.kind === "new" && "bg-success/10",
              )}
              data-line={line.kind}
              data-model={line.name}
              key={line.name}
            >
              <span className="flex min-w-0 flex-col">
                <span
                  className={cn(
                    "truncate",
                    line.kind === "gone"
                      ? "text-muted-foreground line-through decoration-1"
                      : "font-medium",
                  )}
                >
                  <span className="sr-only">
                    {line.kind === "new"
                      ? "Added: "
                      : line.kind === "gone"
                        ? "Removed: "
                        : ""}
                  </span>
                  {labelOf(line.name, catalogue.data)}
                </span>
                <span className="truncate text-muted-foreground text-xs">
                  {line.name}
                </span>
              </span>
              {line.name === defaultModel ? (
                <Badge variant="secondary">Default</Badge>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SetBotModelsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const read = (output ?? {}) as ModelsOutput;
  const action = read.action ?? (args.action === "read" ? "read" : "set");
  const bot = typeof read.bot?.name === "string" ? read.bot.name : undefined;
  // The Bot, drawn as its orb in the card's header.
  const shown = cardBotOf(read.bot) ?? null;
  const screen =
    typeof read.screen?.path === "string" && state === "done"
      ? {
          to: read.screen.path,
          label: openScreen(read.screen.label ?? "Bot settings"),
        }
      : undefined;

  if (action === "read")
    return (
      <SettingsReadCard
        bot={shown}
        caption={bot}
        icon={IconCpu}
        state={state}
        title="Allowed models"
        {...(reason ? { reason } : {})}
        {...(screen ? { link: screen } : {})}
      >
        {read.chosenHere === false ? (
          <p className="text-muted-foreground text-sm">
            This Bot brings its own model, so the list doesn't apply to it.
          </p>
        ) : (
          <ModelList
            after={{ allowed: read.allowed, models: read.models }}
            defaultModel={read.defaultModel}
          />
        )}
      </SettingsReadCard>
    );

  const change = settingsChangeOf(output);
  const after: Allowed = read.after ?? {
    allowed: typeof args.allowed === "string" ? args.allowed : undefined,
    models: args.models,
  };
  return (
    <SettingsChangeCard
      bot={shown}
      change={change ? { summary: change.summary } : null}
      icon={IconCpu}
      lead={
        state === "running" ? undefined : (
          <ModelList
            after={after}
            before={read.before}
            defaultModel={read.defaultModel}
          />
        )
      }
      state={state}
      title={bot ? `Allowed models for ${bot}` : "Allowed models"}
      {...(reason ? { reason } : {})}
    >
      {screen ? <ScreenLink {...screen} /> : null}
    </SettingsChangeCard>
  );
}

/** The approval card's body: the summary, then which models come in and which go. */
export const SetBotModelsApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const after = (change.after ?? {
    allowed: args.allowed,
    models: args.models,
  }) as Allowed;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{change.summary}</p>
      <ModelList after={after} before={change.before as Allowed | undefined} />
    </div>
  );
};
