import { appToolName, humanise } from "@openbot/shared/tool-name";
import {
  WHAT_IF_INTENT_WORDS,
  type WhatIfIntent,
} from "@openbot/shared/what-if";
import { Fragment } from "react";
import { IconInfoCircle, IconZoomQuestion } from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { statusWash } from "@/components/ui/status-tint";
import { OUTCOMES, VerdictPill } from "@/components/what-if/what-if-result";
import { cn } from "@/lib/utils";
import { CardLabel, CardRows } from "./admin-card-parts";
import { GovernanceReadCard } from "./governance-card-parts";
import type {
  WhatIfCardResult,
  WhatIfLayerRow,
  WhatIfVerdict,
} from "./governance-tool-results";
import type { SettingsToolCallState } from "./registry";
import { ScreenLink } from "./screen-link";

/**
 * `check_what_if`: what OpenBot would do with one action, as Admin's What would happen draws it. The
 * outcome first, the action as the screen's chips, then one row per control in the order OpenBot
 * asks them: the one that decides tinted and marked, the ones a real action would never reach faded.
 */

/** What the row's detail line is about, by control, as the screen labels it. */
const BASIS_WORDS: Record<string, string> = {
  grant: "Not given",
  app_allowlist: "Setting",
  capabilities: "Permission",
  network: "Allowlist",
  boundaries: "Rule",
  safety: "Why",
  approvals: "Rule",
};

/** The page each control's setting is on, as the sidebar names it. */
const PAGE_WORDS: Record<string, string> = {
  "/admin/plugins": "Open Admin → Connectors",
  "/admin/permissions": "Open Permissions",
  "/admin/computers": "Open Computers",
  "/admin/boundaries": "Open Boundaries",
  "/admin/approvals": "Open Approvals",
};

/** The tint on the row that settles the action, as the screen tints it. */
const DECIDES_ROW: Record<WhatIfVerdict, string> = {
  allows: "",
  refuses: statusWash.destructive,
  asks: statusWash.warning,
  hands_off: statusWash.warning,
  trial: "",
};

/** A chip that states one part of the action, in the screen's chip words. */
function Chip({ title, value }: { title: string; value: string }) {
  return (
    <span
      className="inline-flex h-7 max-w-full items-center gap-1 rounded-lg bg-secondary px-2.5 text-secondary-foreground text-xs"
      data-what-if-chip={title}
    >
      <span className="shrink-0 text-muted-foreground">{title}:</span>
      <span className="min-w-0 truncate">{value}</span>
    </span>
  );
}

function ActionChips({
  action,
}: {
  action: NonNullable<WhatIfCardResult["action"]>;
}) {
  const intent = action.intent
    ? (WHAT_IF_INTENT_WORDS[action.intent as WhatIfIntent] ??
      humanise(action.intent))
    : null;
  const chips: [string, string | null][] = [
    ["Bot", action.bot],
    ["Runs as", action.who],
    ["Started by", action.started || null],
    ["Uses", action.surface === "app" ? "A connector" : "Its computer"],
    ...(action.surface === "app"
      ? ([
          ["Connector", action.app],
          // In words without the app it is on, which the chip before it names: "Send email".
          [
            "Tool",
            action.tool
              ? appToolName(action.app ?? "", action.tool).label
              : null,
          ],
        ] as [string, string | null][])
      : ([
          ["Does", intent],
          ["Site", action.host],
        ] as [string, string | null][])),
  ];
  return (
    <div className="flex flex-wrap gap-2" data-what-if-chips>
      {chips.map(([title, value]) =>
        value ? <Chip key={title} title={title} value={value} /> : null,
      )}
    </div>
  );
}

function LayerRow({ layer }: { layer: WhatIfLayerRow }) {
  const page = layer.page ? PAGE_WORDS[layer.page] : undefined;
  const footer = layer.basis || layer.caveat || page;
  return (
    <Item
      className={cn(
        layer.decides && DECIDES_ROW[layer.verdict],
        layer.unreached && "opacity-60",
      )}
      data-decides={layer.decides ? "true" : undefined}
      data-layer={layer.id}
      data-unreached={layer.unreached ? "true" : undefined}
      size="sm"
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">
          {layer.title}
          {layer.decides ? (
            <span className="ms-2 whitespace-nowrap font-medium text-foreground text-xs">
              Decides
            </span>
          ) : layer.unreached ? (
            <span className="ms-2 whitespace-nowrap font-normal text-muted-foreground text-xs">
              Not reached
            </span>
          ) : null}
        </ItemTitle>
        <ItemDescription className="line-clamp-none wrap-anywhere">
          {layer.summary}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="shrink-0 self-start">
        <VerdictPill verdict={layer.verdict} />
      </ItemActions>
      {footer ? (
        <ItemFooter className="flex-col items-start gap-1 text-muted-foreground text-xs">
          {layer.basis ? (
            <span className="wrap-anywhere">
              <span className="font-medium text-foreground/80">
                {BASIS_WORDS[layer.id] ?? "Why"}:
              </span>{" "}
              {layer.basis}
            </span>
          ) : null}
          {layer.caveat ? (
            <span className="flex gap-1">
              <IconInfoCircle className="mt-px size-3.5 shrink-0" />
              <span>{layer.caveat}</span>
            </span>
          ) : null}
          {page && layer.page ? (
            // The link every settings card opens a screen with, so the card has one kind of link.
            <ScreenLink label={page} to={layer.page} />
          ) : null}
        </ItemFooter>
      ) : null}
    </Item>
  );
}

/** The answer: what happens, the action, each control's row, and what only a real action shows. */
function Verdict({ result }: { result: WhatIfCardResult }) {
  if (!result.understood)
    return (
      <p className="text-sm text-warning" data-what-if-unclear>
        {result.unclear ??
          "OpenBot couldn't tell which action this is. Name the Bot, how it was started and what it would do."}
      </p>
    );
  const outcome = result.outcome ? OUTCOMES[result.outcome] : null;
  return (
    <>
      {outcome ? (
        <div
          className="flex items-start gap-3"
          data-what-if-result={result.outcome}
        >
          <span
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-md",
              outcome.tone,
            )}
          >
            <outcome.icon aria-hidden className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="font-medium text-sm">{outcome.label}</p>
            {result.headline ? (
              <p className="break-words text-muted-foreground text-sm">
                {result.headline}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {result.action ? <ActionChips action={result.action} /> : null}
      {result.layers.length > 0 ? (
        <section data-section="What happens">
          <CardLabel>Each control, in the order OpenBot checks them</CardLabel>
          <CardRows>
            {result.layers.map((layer, index) => (
              <Fragment key={layer.id}>
                {index > 0 ? <Separator /> : null}
                <LayerRow layer={layer} />
              </Fragment>
            ))}
          </CardRows>
        </section>
      ) : null}
      {result.recorded ? (
        <p className="text-muted-foreground text-xs">
          <span className="font-medium text-foreground/80">
            When it happened:
          </span>{" "}
          {result.recorded.outcome}. {result.recorded.summary}
        </p>
      ) : null}
      {result.notChecked.length > 0 ? (
        <div className="text-muted-foreground text-xs">
          <p>Not checked here, because only a real action shows it:</p>
          <ul className="mt-1 list-disc ps-4">
            {result.notChecked.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

export function WhatIfCard({
  result,
  asked,
  state,
  message,
}: {
  result?: WhatIfCardResult;
  asked: Record<string, unknown>;
  state: SettingsToolCallState;
  message?: string;
}) {
  const question =
    result?.question ??
    (typeof asked.question === "string" ? asked.question : null);
  return (
    <GovernanceReadCard
      caption={
        state === "done" && result && !result.understood
          ? "Couldn't tell which action this is"
          : "Admin · What would happen"
      }
      icon={IconZoomQuestion}
      reason={message}
      screens={result?.screens}
      state={state}
      title={question ?? "Why this happened"}
      wrapTitle
    >
      {result ? <Verdict result={result} /> : null}
    </GovernanceReadCard>
  );
}
