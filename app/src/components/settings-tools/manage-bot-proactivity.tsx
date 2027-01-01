import type { ReactNode } from "react";
import { Badge } from "@/components/gallery/frame";
import {
  IconBulb,
  IconPlayerPause,
  IconThumbDown,
  IconThumbUp,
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
import { statusFill } from "@/components/ui/status-tint";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { CardLabel, CardRows, ChangeRows } from "./admin-card-parts";
import type { ChangeLine } from "./admin-tool-results";

/**
 * `manage_bot`'s Proactivity actions, drawn as a Bot's Proactivity page draws them
 * (`components/suggestions/proactivity-page.tsx`): **Proactivity is paused** with its reason, what
 * it raised with **Useful** and **Not useful**, and **What it has learned**, one point a line. Read
 * from the tool's answer alone, so the card is the same live and after a reload.
 *
 * Stacked for the chat column: every line of what it learned is a row of its own, never two
 * columns side by side.
 */

export type ProactivityAction =
  | "read_proactivity"
  | "teach_proactivity"
  | "rate_raised"
  | "turn_proactivity_back_on";

export const PROACTIVITY_ACTIONS: readonly ProactivityAction[] = [
  "read_proactivity",
  "teach_proactivity",
  "rate_raised",
  "turn_proactivity_back_on",
];

export const isProactivityAction = (
  action: string | undefined,
): action is ProactivityAction =>
  (PROACTIVITY_ACTIONS as readonly (string | undefined)[]).includes(action);

type Verdict = "useful" | "not_useful";

type FindingShownState = "for_review" | "opened" | "dismissed";

/** A finding's state in the words the Bot's Findings list uses (bot-profile/bot-findings.tsx). */
const FINDING_WORDS: Record<FindingShownState, string> = {
  for_review: "For review",
  opened: "Opened",
  dismissed: "Dismissed",
};

const findingStateOf = (value: unknown): FindingShownState | null =>
  value === "for_review" || value === "opened" || value === "dismissed"
    ? value
    : null;

export type ProactivityShown = {
  paused: boolean;
  why: string | null;
  allowed: boolean;
  learned: string[];
  raised: {
    id: string;
    title: string;
    detail: string | null;
    verdict: Verdict | null;
  }[];
  raisedCount: number;
  /**
   * Its Findings list, newest first, as the Bot's page lists it: each with where it stands for the
   * person and the lines the Bot read in its source. Empty from a server from before.
   */
  findings: {
    id: string;
    title: string;
    state: FindingShownState;
    sourceApp: string | null;
    excerpt: string | null;
  }[];
  added?: string[];
  removed?: string[];
  rated?: {
    id: string;
    title: string;
    verdict: Verdict;
    reasons: string[];
    ownWords: string | null;
    line: string;
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const texts = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
const verdictOf = (value: unknown): Verdict | null =>
  value === "useful" || value === "not_useful" ? value : null;

/** The answer's `proactivity`, read tolerantly: what this app doesn't know is left out. */
export function proactivityOf(value: unknown): ProactivityShown | undefined {
  if (!isRecord(value)) return undefined;
  const raised = Array.isArray(value.raised)
    ? value.raised.flatMap((item) => {
        if (!isRecord(item)) return [];
        const id = text(item.id);
        const title = text(item.title);
        return id && title !== undefined
          ? [
              {
                id,
                title,
                detail: text(item.detail) ?? null,
                verdict: verdictOf(item.verdict),
              },
            ]
          : [];
      })
    : [];
  const findings = Array.isArray(value.findings)
    ? value.findings.flatMap((item) => {
        if (!isRecord(item)) return [];
        const id = text(item.id);
        const title = text(item.title);
        const state = findingStateOf(item.state);
        return id && title !== undefined && state
          ? [
              {
                id,
                title,
                state,
                sourceApp: text(item.sourceApp) ?? null,
                excerpt: text(item.excerpt) ?? null,
              },
            ]
          : [];
      })
    : [];
  const rated = isRecord(value.rated) ? value.rated : undefined;
  const ratedVerdict = verdictOf(rated?.verdict);
  return {
    paused: value.paused === true,
    why: text(value.why) ?? null,
    allowed: value.allowed !== false,
    learned: texts(value.learned),
    raised,
    raisedCount:
      typeof value.raisedCount === "number" ? value.raisedCount : raised.length,
    findings,
    ...(Array.isArray(value.added) ? { added: texts(value.added) } : {}),
    ...(Array.isArray(value.removed) ? { removed: texts(value.removed) } : {}),
    ...(rated && ratedVerdict && text(rated.id) && text(rated.title)
      ? {
          rated: {
            id: text(rated.id) ?? "",
            title: text(rated.title) ?? "",
            verdict: ratedVerdict,
            reasons: texts(rated.reasons),
            ownWords: text(rated.ownWords) ?? null,
            line: text(rated.line) ?? "",
          },
        }
      : {}),
  };
}

/** The Not useful reasons, in the words the Not useful popover uses. */
const REASON_WORDS: Record<string, string> = {
  already_knew: "Already knew",
  not_my_job: "Not my job",
  too_small: "Too small",
};

/** Rows divided as the page's lists are. */
function Rows({ children }: { children: ReactNode[] }) {
  return (
    <CardRows>
      {children.map((child, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are drawn once, in a fixed order
        <div key={index}>
          {index > 0 ? <Separator /> : null}
          {child}
        </div>
      ))}
    </CardRows>
  );
}

/**
 * A line of the note as a row reads it: without the "- " a list marker gives it. The note keeps each
 * point as a Markdown list item ("- Worth raising: …"), and in a row of its own, beside its bulb,
 * the dash read as a stray character.
 */
export function learnedLineShown(line: string): string {
  return line.replace(/^\s*[-*•]\s+/, "");
}

/** One line of What it has learned. */
function LearnedRow({ line, mark }: { line: string; mark?: "new" | "gone" }) {
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconBulb />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle
          className={cn(
            "line-clamp-none w-auto break-words font-normal",
            mark === "gone" &&
              "text-muted-foreground line-through decoration-foreground/30",
          )}
        >
          {learnedLineShown(line)}
        </ItemTitle>
      </ItemContent>
      {mark ? (
        <ItemActions>
          <Badge tone={mark === "new" ? "positive" : "neutral"}>
            {mark === "new" ? "New" : "Taken out"}
          </Badge>
        </ItemActions>
      ) : null}
    </Item>
  );
}

/** What it has learned, as the page's box holds it, with what changed marked. */
function Learned({
  lines,
  added = [],
  removed = [],
}: {
  lines: readonly string[];
  added?: readonly string[];
  removed?: readonly string[];
}) {
  const rows = [
    ...lines.map((line) => (
      <LearnedRow
        key={line}
        line={line}
        {...(added.includes(line) ? { mark: "new" as const } : {})}
      />
    )),
    ...removed.map((line) => (
      <LearnedRow key={`gone-${line}`} line={line} mark="gone" />
    )),
  ];
  return (
    <div>
      <CardLabel>What it has learned</CardLabel>
      {rows.length > 0 ? (
        <Rows>{rows}</Rows>
      ) : (
        <p className="text-muted-foreground text-sm">
          Nothing yet. Say Useful or Not useful on what it raises, or tell it
          what's worth raising.
        </p>
      )}
    </div>
  );
}

/** A thumb, as the Useful and Not useful buttons draw it. */
function Thumb({ verdict }: { verdict: Verdict }) {
  return verdict === "useful" ? <IconThumbUp /> : <IconThumbDown />;
}

/** What it raised that is still open, as the page lists it, with what the person said of each. */
function Raised({
  items,
  count,
}: {
  items: ProactivityShown["raised"];
  count: number;
}) {
  if (items.length === 0) return null;
  const more = count - items.length;
  return (
    <div>
      {/* The page's own heading for what the Bot raised. */}
      <CardLabel>Suggested next steps</CardLabel>
      <Rows>
        {items.map((item) => (
          <Item key={item.id} size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle className="line-clamp-2 w-auto">
                {item.title}
              </ItemTitle>
              {item.detail ? (
                <ItemDescription className="line-clamp-2">
                  {item.detail}
                </ItemDescription>
              ) : null}
            </ItemContent>
            {item.verdict ? (
              <ItemActions>
                <Badge
                  tone={item.verdict === "useful" ? "positive" : "neutral"}
                >
                  {item.verdict === "useful" ? "Useful" : "Not useful"}
                </Badge>
              </ItemActions>
            ) : null}
          </Item>
        ))}
      </Rows>
      {more > 0 ? (
        <p className="mt-1.5 text-muted-foreground text-xs">
          And {more} more on its page.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Its Findings list, as the Bot's page lists it: each finding's title over where it stands and the
 * app it was found in ("Opened · Google Drive"), and under it the lines the Bot read there, quoted.
 */
function Findings({ items }: { items: ProactivityShown["findings"] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <CardLabel>Findings</CardLabel>
      <Rows>
        {items.map((item) => (
          <Item
            data-finding={item.id}
            data-finding-state={item.state}
            key={item.id}
            size="sm"
          >
            <ItemContent className="min-w-0">
              <ItemTitle
                className={cn(
                  "line-clamp-2 w-auto",
                  item.state === "dismissed" && "text-muted-foreground",
                )}
              >
                {item.title}
              </ItemTitle>
              <ItemDescription>
                {[FINDING_WORDS[item.state], item.sourceApp]
                  .filter(Boolean)
                  .join(" · ")}
              </ItemDescription>
              {item.excerpt ? (
                <blockquote className="mt-1 line-clamp-3 border-border border-l-2 pl-2.5 text-muted-foreground text-xs">
                  {item.excerpt}
                </blockquote>
              ) : null}
            </ItemContent>
          </Item>
        ))}
      </Rows>
    </div>
  );
}

/** Proactivity is paused, as the page's notice says it. */
function PausedNotice({ why }: { why: string | null }) {
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-lg border border-warning/30 px-3 py-2.5",
        statusFill.warning,
      )}
      role="status"
    >
      <IconPlayerPause className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0">
        <p className="font-medium text-sm">Proactivity is paused</p>
        {why ? <p className="text-muted-foreground text-xs">{why}</p> : null}
      </div>
    </div>
  );
}

/** Said when an admin turned proactivity off for the person: then nothing looks, paused or not. */
function AdminOff() {
  return (
    <p className="text-muted-foreground text-xs">
      An admin has turned proactivity off for you, so it doesn't look until
      that's back on.
    </p>
  );
}

/** The Proactivity switch, as it now stands. Never pressable here. */
function ProactivitySwitch({ on }: { on: boolean }) {
  return (
    <CardRows>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconBulb />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>Proactivity</ItemTitle>
          <ItemDescription>
            {on ? "Looking at what it can read." : "Paused."}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label="Proactivity"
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

/** What one thing it raised was said to be, and the line it learned. */
function Rated({ rated }: { rated: NonNullable<ProactivityShown["rated"]> }) {
  const why = [
    ...rated.reasons.map((reason) => REASON_WORDS[reason] ?? reason),
    ...(rated.ownWords ? [`"${rated.ownWords}"`] : []),
  ];
  return (
    <div className="flex flex-col gap-3">
      <CardRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <Thumb verdict={rated.verdict} />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="line-clamp-2 w-auto">{rated.title}</ItemTitle>
            {why.length > 0 ? (
              <ItemDescription className="line-clamp-2">
                {why.join(" · ")}
              </ItemDescription>
            ) : null}
          </ItemContent>
          <ItemActions>
            <Badge tone={rated.verdict === "useful" ? "positive" : "neutral"}>
              {rated.verdict === "useful" ? "Useful" : "Not useful"}
            </Badge>
          </ItemActions>
        </Item>
      </CardRows>
      {rated.line ? (
        <div>
          <CardLabel>It learned</CardLabel>
          <Rows>
            {[<LearnedRow key="line" line={rated.line} mark="new" />]}
          </Rows>
        </div>
      ) : null}
    </div>
  );
}

/** The body of a done card for one of these actions. */
export function ProactivityDone({
  action,
  shown,
}: {
  action: ProactivityAction;
  shown: ProactivityShown;
}) {
  switch (action) {
    case "read_proactivity":
      return (
        <div className="flex flex-col gap-3">
          {shown.paused ? <PausedNotice why={shown.why} /> : null}
          {shown.allowed ? null : <AdminOff />}
          <Raised count={shown.raisedCount} items={shown.raised} />
          {/* What Suggested next steps already shows isn't listed twice. */}
          <Findings
            items={shown.findings.filter(
              (finding) => !shown.raised.some((item) => item.id === finding.id),
            )}
          />
          <Learned lines={shown.learned} />
        </div>
      );
    case "teach_proactivity":
      return (
        <Learned
          added={shown.added ?? []}
          lines={shown.learned}
          removed={shown.removed ?? []}
        />
      );
    case "rate_raised":
      return shown.rated ? <Rated rated={shown.rated} /> : null;
    case "turn_proactivity_back_on":
      return (
        <div className="flex flex-col gap-2">
          <ProactivitySwitch on={!shown.paused} />
          {shown.allowed ? null : <AdminOff />}
        </div>
      );
  }
}

/** What was done, in the past tense, under the Bot's name. */
export function proactivityCaption(
  action: ProactivityAction,
  shown: ProactivityShown | undefined,
): string {
  switch (action) {
    case "read_proactivity":
      return shown?.paused
        ? "Its proactivity is paused for you."
        : "Its proactivity for you.";
    case "teach_proactivity":
      return "It reads this every time it looks.";
    case "rate_raised":
      return shown?.rated?.verdict === "not_useful"
        ? "It learned this wasn't worth raising."
        : "It learned this was worth raising.";
    case "turn_proactivity_back_on":
      return "Looking again. It tells you when something needs you.";
  }
}

/** Each action's mark and its badge's words. */
export const PROACTIVITY_LOOK: Record<
  ProactivityAction,
  {
    icon: typeof IconBulb;
    running: string;
    done: string;
  }
> = {
  read_proactivity: { icon: IconBulb, running: "Reading", done: "Proactivity" },
  teach_proactivity: { icon: IconBulb, running: "Saving", done: "Learned" },
  rate_raised: { icon: IconThumbUp, running: "Saving", done: "Learned" },
  turn_proactivity_back_on: {
    icon: IconBulb,
    running: "Turning on",
    done: "On",
  },
};

/**
 * The approval card's body while one of these waits: the change in a sentence, then what it changes
 * drawn as the page draws it: the lines of What it has learned that come and go, the thing it raised
 * with the line it would learn, or the Proactivity switch.
 */
export function ProactivityApproval({
  action,
  summary,
  changes,
}: {
  action: ProactivityAction;
  summary: string;
  changes: readonly ChangeLine[];
}) {
  const learned = changes.filter(
    (line) => line.label === "What it has learned",
  );
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{summary}</p>
      {action === "teach_proactivity" ? (
        <div>
          <CardLabel>What it has learned</CardLabel>
          <Rows>
            {[
              ...learned
                .filter((line) => line.after)
                .map((line) => (
                  <LearnedRow
                    key={`+${line.after}`}
                    line={line.after ?? ""}
                    mark="new"
                  />
                )),
              ...learned
                .filter((line) => line.before && !line.after)
                .map((line) => (
                  <LearnedRow
                    key={`-${line.before}`}
                    line={line.before ?? ""}
                    mark="gone"
                  />
                )),
            ]}
          </Rows>
        </div>
      ) : null}
      {action === "rate_raised"
        ? (() => {
            const said = changes.find(
              (line) => line.label !== "What it has learned",
            );
            const verdict: Verdict =
              said?.after === "Useful" ? "useful" : "not_useful";
            const line = learned[0]?.after;
            return (
              <div className="flex flex-col gap-3">
                {said ? (
                  <CardRows>
                    <Item size="sm">
                      <ItemMedia variant="icon">
                        <Thumb verdict={verdict} />
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle className="line-clamp-2 w-auto">
                          {said.label}
                        </ItemTitle>
                      </ItemContent>
                      <ItemActions>
                        <Badge
                          tone={verdict === "useful" ? "positive" : "neutral"}
                        >
                          {said.after}
                        </Badge>
                      </ItemActions>
                    </Item>
                  </CardRows>
                ) : null}
                {line ? (
                  <div>
                    <CardLabel>It learns</CardLabel>
                    <Rows>
                      {[<LearnedRow key="line" line={line} mark="new" />]}
                    </Rows>
                  </div>
                ) : null}
              </div>
            );
          })()
        : null}
      {action === "turn_proactivity_back_on" && changes.length > 0 ? (
        <ChangeRows changes={changes} icon={IconBulb} />
      ) : null}
    </div>
  );
}
