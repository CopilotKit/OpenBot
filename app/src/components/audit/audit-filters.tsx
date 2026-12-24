import {
  AUDIT_EFFECT_WORDS,
  AUDIT_EFFECTS,
  AUDIT_INTENT_WORDS,
  AUDIT_INTENTS,
  type AuditEffect,
  type AuditFilters,
  auditFilterParams,
  hasAuditFilters,
} from "@openbot/shared/audit-filters";
import { auditTypeWords } from "@openbot/shared/audit-words";
import { dateTimeFormat } from "@openbot/shared/time-text";
import {
  appToolName,
  connectorName,
  humanise,
} from "@openbot/shared/tool-name";
import { type ReactElement, type ReactNode, useState } from "react";
import { botChoice, personChoice } from "@/components/filters/choices";
import { PagedPicker } from "@/components/filters/paged-picker";
import { IconChevronDown, IconCirclePlus, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { GONE_BOT } from "@/lib/agents/bot-names";
import type { AuditFilterLabels } from "@/lib/audit/ask";
import {
  type AuditOutcome,
  CHANGE_OUTCOMES,
  COMPUTER_ACTION_EVENT_TYPES,
  DID_NOT_HAPPEN_EVENT_TYPES,
  REFUSED_EVENT_TYPES,
} from "@/lib/audit/outcome";
import {
  type AuditVocabulary,
  auditVocabularyBotPagesQueryOptions,
} from "@/lib/audit/queries";
import { loadFailure } from "@/lib/load-failure";
import { organizationMemberPagesQueryOptions } from "@/lib/organizations/queries";
import { DELETED_USER, isDeletedUser } from "@/lib/people/deleted-user";

/**
 * Admin's filters on the trail, as chips: the one place a filter is set, beside the search.
 *
 * An answer to a question arrives as chips, and the same chips are added by hand from Add filter, so
 * a filter the model chose is one an admin can read, change and remove like any other. Every chip is
 * asked of the server, so it reaches the whole trail and not only the rows loaded, and the export
 * carries it. Outcome, Bot and Started by are chips too: as separate buttons beside these they set
 * the same thing twice, once on the loaded rows and once on the server.
 */

/** Two filters that each name event types, or each name one value, both have to hold. */
const MATCHES_NOTHING = "none";

/**
 * The trail's own filters and the outcome, which the page asks for by event type: Blocked and Did
 * not happen are the lists the saved views are built from, and Allowed is everything else.
 */
export type ChipFilters = AuditFilters & { outcome?: AuditOutcome[] };

type ChipKey = keyof ChipFilters;

const OUTCOMES: { value: AuditOutcome; label: string }[] = [
  { value: "allowed", label: "Allowed" },
  { value: "refused", label: "Blocked" },
  { value: "did-not-happen", label: "Did not happen" },
];

const OUTCOME_TYPES: Record<
  Exclude<AuditOutcome, "allowed">,
  readonly string[]
> = {
  refused: REFUSED_EVENT_TYPES,
  "did-not-happen": DID_NOT_HAPPEN_EVENT_TYPES,
};

/** Several Bots travel as one `bot` value, separated by commas, the way the server reads them. */
const botsOf = (bot: string | undefined) =>
  bot ? bot.split(",").filter(Boolean) : [];

/** Where a set of event types is already asked for, the two sets have to hold together. */
function narrowed(existing: string | null, values: readonly string[]): string {
  if (!existing) return values.join(",");
  const have = new Set(existing.split(","));
  const both = values.filter((item) => have.has(item));
  return both.length > 0 ? both.join(",") : MATCHES_NOTHING;
}

/**
 * A view's query with the chips' filters asked for too, for the table and the export alike.
 *
 * Where the view already names types or initiators, the chips narrow them: Blocked with "app calls"
 * is the app calls that were blocked. Two sets with nothing in common, or two different Bots, ask for
 * a value no row carries, so the table says No matches rather than quietly dropping one of them.
 */
export function withFilters(search: string, filters: ChipFilters): string {
  const { outcome = [], ...trail } = filters;
  const outcomes = OUTCOMES.length > outcome.length ? outcome : [];
  if (!hasAuditFilters(trail) && outcomes.length === 0) return search;
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  for (const [key, value] of auditFilterParams(trail)) {
    const existing = params.get(key);
    if (
      key === "eventType" ||
      key === "initiatorKind" ||
      key === "credentialKind" ||
      key === "bot"
    )
      params.set(key, narrowed(existing, value.split(",")));
    else params.set(key, value);
  }
  if (outcomes.length > 0) {
    if (!outcomes.includes("allowed")) {
      const types = outcomes.flatMap(
        (chosen) => OUTCOME_TYPES[chosen as Exclude<AuditOutcome, "allowed">],
      );
      params.set("eventType", narrowed(params.get("eventType"), types));
      // Did not happen is also every change that failed or whose end is unknown, whatever its type.
      if (outcomes.includes("did-not-happen"))
        params.set("changeOutcome", CHANGE_OUTCOMES.join(","));
    } else {
      // Allowed is every row that is neither of the others, so it is asked as what to leave out.
      const left = (["refused", "did-not-happen"] as const)
        .filter((other) => !outcomes.includes(other))
        .flatMap((other) => OUTCOME_TYPES[other]);
      const already = params.get("excludeEventType")?.split(",") ?? [];
      params.set(
        "excludeEventType",
        [...new Set([...already, ...left])].join(","),
      );
    }
  }
  return `?${params.toString()}`;
}

/** Whether two sets of filters ask the server the same thing. */
export function sameFilters(a: ChipFilters, b: ChipFilters): boolean {
  return withFilters("", a) === withFilters("", b);
}

const STARTED_BY: Record<string, string> = {
  person: "A person",
  routine: "A routine",
  handoff: "Another Bot",
  responsibility: "A goal",
  memory: "A memory source",
  deployment: "OpenBot",
  directory: "Your company's directory",
  unknown: "Not recorded",
};

/** How a person reached OpenBot to do it, as the Signed in with filter names it. */
const SIGNED_IN_WITH: Record<string, string> = {
  session: "Their sign-in",
  "api-key": "An API key",
  "app-token": "An OpenBot app",
};

/** Groups of event types an admin adds by name, from the lists the saved views are built from. */
const TYPE_GROUPS: { label: string; types: readonly string[] }[] = [
  { label: "Blocked", types: REFUSED_EVENT_TYPES },
  { label: "Did not happen", types: DID_NOT_HAPPEN_EVENT_TYPES },
  {
    label: "Connector calls",
    types: ["mcp.call_succeeded", "mcp.call_failed", "mcp.call_rejected"],
  },
  { label: "Computer actions", types: COMPUTER_ACTION_EVENT_TYPES },
  {
    label: "Approvals",
    types: [
      "approval.evaluated",
      "approval.person_decided",
      "approval.withdrawn",
    ],
  },
];

/** One event type in words: the same words the reading is given (`auditTypeWords`). */
const typeWords = auditTypeWords;

/** Several values in one chip: the first two, then how many more. */
function some(values: string[]): string {
  return values.length <= 2
    ? values.join(", ")
    : `${values.slice(0, 2).join(", ")} +${values.length - 2}`;
}

const dateWords = (iso: string) =>
  dateTimeFormat({
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

/** A `datetime-local` value for a moment, in the browser's own time. */
function localInput(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

type Names = {
  labels: AuditFilterLabels;
  vocabulary: AuditVocabulary | undefined;
  /** Why the vocabulary isn't here, once its read has answered: a hold, or a failure. */
  vocabularyFailed?: unknown;
  nameFor: (botId: string) => string;
  /**
   * How the Bot and Person filters are chosen: "paged", a search over the server's pages (the
   * vocabulary then carries no Bots or people), or "whole", the vocabulary's lists, on an OpenBot
   * older than the pickers.
   */
  pickers?: AuditPickers;
};

/** How the Bot and Person chips pick, and where the names of what was picked are kept. */
export type AuditPickers = {
  kind: "paged" | "whole";
  /** The organization the people are searched in. */
  organizationId: string | undefined;
  /** Told the name a picked Bot or person is shown by, so its chip names it. */
  onPicked: (list: "bots" | "people", id: string, label: string) => void;
};

/** Filters chosen from a paged picker, rather than from the vocabulary. */
const PICKED = new Set<ChipKey>(["bot", "actorUserId"]);

/** The vocabulary's own lists, as every chip picked before the pickers paged. */
const WHOLE_LISTS: AuditPickers = {
  kind: "whole",
  organizationId: undefined,
  onPicked: () => {},
};

/** A name the roster gave, or nothing when it has none: still loading, or the Bot is gone. */
function rosterName(name: string): string | undefined {
  return name && name !== GONE_BOT ? name : undefined;
}

function appName(key: string, names: Names): string {
  return (
    names.labels.apps[key] ??
    names.vocabulary?.apps.find((app) => app.key === key)?.name ??
    connectorName(key)
  );
}

/**
 * A tool in the words its Activity row uses, from the app the trail says it is on: "Send email",
 * not "Gmail send email" (the app's prefix) or `GMAIL_SEND_EMAIL`. With no app known, its words.
 */
function toolWords(
  tool: string,
  vocabulary: AuditVocabulary | undefined,
): string {
  const app = vocabulary?.tools.find((entry) => entry.tool === tool)?.app;
  return app ? appToolName(app, tool).label : humanise(tool);
}

function personName(id: string, names: Names): string {
  if (isDeletedUser(id)) return DELETED_USER;
  const person = names.vocabulary?.people.find((entry) => entry.id === id);
  return names.labels.people[id] ?? person?.name ?? person?.email ?? id;
}

function ruleName(rule: string, names: Names): string {
  const named =
    names.labels.rules[rule] ??
    names.vocabulary?.rules.find((entry) => entry.rule === rule)?.name;
  return named ?? (rule.length > 48 ? `${rule.slice(0, 47)}…` : rule);
}

/** What a chip says: the filter, then its values in words. */
export function chipText(
  key: ChipKey,
  filters: ChipFilters,
  names: Names,
): string {
  switch (key) {
    case "outcome":
      return `Outcome: ${some((filters.outcome ?? []).map((value) => OUTCOMES.find((entry) => entry.value === value)?.label ?? value))}`;
    case "bot":
      return `Bot: ${some(botsOf(filters.bot).map((id) => names.labels.bots[id] ?? (names.nameFor(id) || id)))}`;
    case "actorUserId":
      return `Person: ${personName(filters.actorUserId as string, names)}`;
    case "initiatorKind":
      return `Started by: ${some((filters.initiatorKind ?? []).map((kind) => STARTED_BY[kind] ?? kind))}`;
    case "credentialKind":
      return `Signed in with: ${some((filters.credentialKind ?? []).map((kind) => SIGNED_IN_WITH[kind] ?? kind))}`;
    case "eventType": {
      const types = filters.eventType ?? [];
      const group = TYPE_GROUPS.find(
        (entry) =>
          entry.types.length === types.length &&
          entry.types.every((type) => types.includes(type)),
      );
      return `Type: ${group?.label ?? some(types.map(typeWords))}`;
    }
    case "app":
      return `Connector: ${some((filters.app ?? []).map((key) => appName(key, names)))}`;
    case "tool":
      return `Tool: ${some((filters.tool ?? []).map((tool) => toolWords(tool, names.vocabulary)))}`;
    case "effect":
      return `Effect: ${AUDIT_EFFECT_WORDS[filters.effect as AuditEffect] ?? filters.effect}`;
    case "intent":
      return `Action: ${some((filters.intent ?? []).map((intent) => AUDIT_INTENT_WORDS[intent] ?? intent))}`;
    case "rule":
      return `Rule: ${ruleName(filters.rule as string, names)}`;
    case "from":
      return `After: ${dateWords(filters.from as string)}`;
    case "to":
      return `Before: ${dateWords(filters.to as string)}`;
  }
}

function without(filters: ChipFilters, key: ChipKey): ChipFilters {
  const next = { ...filters };
  delete next[key];
  return next;
}

type ListKey =
  | "outcome"
  | "bot"
  | "eventType"
  | "initiatorKind"
  | "credentialKind"
  | "app"
  | "tool"
  | "intent";

/** The values a list filter holds. */
function listOf(filters: ChipFilters, key: ListKey): string[] {
  return key === "bot"
    ? botsOf(filters.bot)
    : ((filters[key] ?? []) as string[]);
}

/** A list filter with one value added or taken away, and gone when it names nothing. */
function toggled(
  filters: ChipFilters,
  key: ListKey,
  value: string,
  on: boolean,
): ChipFilters {
  const current = listOf(filters, key);
  const next = on
    ? [...new Set([...current, value])]
    : current.filter((item) => item !== value);
  if (next.length === 0) return without(filters, key);
  return { ...filters, [key]: key === "bot" ? next.join(",") : next };
}

/** The values one filter can take, as menu items: ticks for a list, a choice for one value. */
function FilterOptions({
  filterKey,
  filters,
  onChange,
  names,
}: {
  filterKey: ChipKey;
  filters: ChipFilters;
  onChange: (next: ChipFilters) => void;
  names: Names;
}) {
  const vocabulary = names.vocabulary;
  const tick = (key: ListKey, value: string, label: string) => (
    <DropdownMenuCheckboxItem
      checked={listOf(filters, key).includes(value)}
      key={value}
      onCheckedChange={(on) => onChange(toggled(filters, key, value, on))}
    >
      <span className="truncate">{label}</span>
    </DropdownMenuCheckboxItem>
  );
  const choose = (
    key: "actorUserId" | "effect" | "rule",
    options: { value: string; label: string }[],
  ) => (
    <DropdownMenuRadioGroup
      onValueChange={(value) => onChange({ ...filters, [key]: value })}
      value={(filters[key] as string | undefined) ?? ""}
    >
      {options.map((option) => (
        <DropdownMenuRadioItem key={option.value} value={option.value}>
          <span className="truncate">{option.label}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
  /*
   * A read that failed said "Loading…" for good. It says why instead: the server's sentence, calmly,
   * while OpenBot holds off (a move, a brief outage), and the failure in red otherwise.
   *
   * In a group: a menu's label is a group's (Base UI's GroupLabel), and drawn outside one it threw,
   * taking the whole page down to "Something went wrong" whenever the choices were still loading.
   */
  const loading = (
    <DropdownMenuGroup>
      {!vocabulary && names.vocabularyFailed ? (
        <DropdownMenuLabel
          className="font-normal text-destructive"
          role="alert"
        >
          {loadFailure(
            names.vocabularyFailed,
            "Couldn't load the choices. Try again in a moment.",
          )}
        </DropdownMenuLabel>
      ) : (
        <DropdownMenuLabel className="font-normal text-muted-foreground">
          {vocabulary ? "Nothing to choose yet" : "Loading…"}
        </DropdownMenuLabel>
      )}
    </DropdownMenuGroup>
  );

  switch (filterKey) {
    case "outcome":
      return OUTCOMES.map((outcome) =>
        tick("outcome", outcome.value, outcome.label),
      );
    case "bot":
      return vocabulary?.bots.length
        ? vocabulary.bots.map((bot) =>
            // The roster's name for it, which says whose a name more than one Bot has is
            // (lib/agents/bot-names.ts); the trail's own name for a Bot that is gone.
            tick("bot", bot.id, rosterName(names.nameFor(bot.id)) ?? bot.name),
          )
        : loading;
    case "actorUserId":
      return vocabulary?.people.length
        ? choose(
            "actorUserId",
            vocabulary.people.map((person) => ({
              value: person.id,
              label: isDeletedUser(person.id)
                ? DELETED_USER
                : (person.name ?? person.email),
            })),
          )
        : loading;
    case "initiatorKind":
      return (
        <>
          {Object.entries(STARTED_BY).map(([kind, label]) =>
            tick("initiatorKind", kind, label),
          )}
        </>
      );
    case "credentialKind":
      return (
        <>
          {Object.entries(SIGNED_IN_WITH).map(([kind, label]) =>
            tick("credentialKind", kind, label),
          )}
        </>
      );
    case "eventType":
      // The types this chip names, so an answer's types can be taken off one by one.
      return (
        <>
          {(filters.eventType ?? []).map((type) =>
            tick("eventType", type, typeWords(type)),
          )}
        </>
      );
    case "app":
      return vocabulary?.apps.length
        ? vocabulary.apps.map((app) => tick("app", app.key, app.name))
        : loading;
    case "tool": {
      const called = vocabulary?.tools.filter((tool) => tool.calls > 0) ?? [];
      const shown = [
        ...new Set([
          ...(filters.tool ?? []),
          ...called.map((tool) => tool.tool),
        ]),
      ];
      return shown.length
        ? shown.map((tool) => tick("tool", tool, toolWords(tool, vocabulary)))
        : loading;
    }
    case "effect":
      return choose(
        "effect",
        AUDIT_EFFECTS.map((effect) => ({
          value: effect,
          label: AUDIT_EFFECT_WORDS[effect],
        })),
      );
    case "intent":
      return (
        <>
          {AUDIT_INTENTS.map((intent) =>
            tick("intent", intent, AUDIT_INTENT_WORDS[intent]),
          )}
        </>
      );
    case "rule":
      return vocabulary?.rules.length
        ? choose(
            "rule",
            vocabulary.rules.map((rule) => ({
              value: rule.rule,
              label: rule.name ?? rule.rule,
            })),
          )
        : loading;
    case "from":
    case "to":
      return null;
  }
}

const FILTER_TITLES: Record<ChipKey, string> = {
  outcome: "Outcome",
  bot: "Bot",
  initiatorKind: "Started by",
  credentialKind: "Signed in with",
  actorUserId: "Person",
  eventType: "Type",
  app: "Connector",
  tool: "Tool",
  effect: "Effect",
  intent: "Action",
  rule: "Rule",
  from: "After",
  to: "Before",
};

/**
 * The Bot and Person filters where this OpenBot pages them: a search over the server's pages, in a
 * popover the chip opens, since a menu that listed every Bot read every Bot. Bots are ticked, several
 * at a time; a person is one, and picking them closes it.
 */
function PickerFilter({
  filterKey,
  filters,
  onChange,
  names,
  open,
  onOpenChange,
  trigger,
  children,
}: {
  filterKey: "bot" | "actorUserId";
  filters: ChipFilters;
  onChange: (next: ChipFilters) => void;
  names: Names;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
  children: ReactNode;
}) {
  const { onPicked, organizationId } = names.pickers ?? WHOLE_LISTS;
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger render={trigger}>
        {children}
        <IconChevronDown className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={filterKey === "bot" ? "Choose Bots" : "Choose a person"}
        className="w-72 max-w-[calc(100vw-2rem)] p-2"
      >
        {filterKey === "bot" ? (
          <PagedPicker
            label="Bots"
            multiple
            noMatch={(typed) => `No Bot or owner matches “${typed}”.`}
            nothingYet="No Bots yet."
            onChoose={(option, on) => {
              const chosen = option as ReturnType<typeof botChoice>;
              onPicked("bots", chosen.value, chosen.chip);
              onChange(toggled(filters, "bot", chosen.value, on));
            }}
            placeholder="Search Bots or owners"
            queryFor={auditVocabularyBotPagesQueryOptions}
            selected={botsOf(filters.bot)}
            toOptions={(page) => page.bots.map(botChoice)}
          />
        ) : (
          <PagedPicker
            label="People"
            noMatch={(typed) =>
              `Nobody in this organization matches “${typed}”.`
            }
            nothingYet="Nobody here yet."
            onChoose={(option) => {
              onPicked("people", option.value, option.label);
              onChange({ ...filters, actorUserId: option.value });
              onOpenChange(false);
            }}
            placeholder="Search people"
            queryFor={(search) =>
              organizationMemberPagesQueryOptions(organizationId ?? "", search)
            }
            selected={filters.actorUserId ? [filters.actorUserId] : []}
            toOptions={(page) => page.members.map(personChoice)}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The menu a chip opens: change what it holds, or take it off. */
function Chip({
  filterKey,
  filters,
  onChange,
  onOpen,
  names,
  pickerOpen = false,
  onPickerOpenChange,
}: {
  filterKey: ChipKey;
  filters: ChipFilters;
  onChange: (next: ChipFilters) => void;
  onOpen: () => void;
  names: Names;
  /** Whether its picker is open, for a Bot or Person chip that pages. */
  pickerOpen?: boolean;
  onPickerOpenChange?: (open: boolean) => void;
}) {
  const value = filters[filterKey];
  // A chip whose picker is open before anything is picked says only what it filters.
  const empty = Array.isArray(value) ? value.length === 0 : !value;
  const text = empty
    ? FILTER_TITLES[filterKey]
    : chipText(filterKey, filters, names);
  const remove = (
    <Button
      aria-label={`Remove ${text}`}
      className="-ml-1 rounded-l-none text-muted-foreground hover:text-foreground"
      onClick={() => {
        onPickerOpenChange?.(false);
        onChange(without(filters, filterKey));
      }}
      size="icon-sm"
      variant="ghost"
    >
      <IconX />
    </Button>
  );
  const trigger = (
    <Button
      className="min-w-0 shrink rounded-r-none pr-1 font-normal"
      onClick={onOpen}
      size="sm"
      variant="ghost"
    />
  );
  // Cut short on a narrow window rather than running past its edge: several Bots, each with whose
  // it is, make a long chip.
  const label = <span className="min-w-0 truncate">{text}</span>;
  return (
    <span
      className="inline-flex min-w-0 max-w-full items-center rounded-lg bg-secondary text-secondary-foreground"
      data-audit-chip={filterKey}
      title={text}
    >
      {filterKey === "from" || filterKey === "to" ? (
        <DateFilter
          filterKey={filterKey}
          filters={filters}
          onChange={onChange}
          trigger={trigger}
        >
          {label}
        </DateFilter>
      ) : (filterKey === "bot" || filterKey === "actorUserId") &&
        names.pickers?.kind === "paged" ? (
        <PickerFilter
          filterKey={filterKey}
          filters={filters}
          names={names}
          onChange={onChange}
          onOpenChange={(open) => onPickerOpenChange?.(open)}
          open={pickerOpen}
          trigger={trigger}
        >
          {label}
        </PickerFilter>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger render={trigger}>
            {label}
            <IconChevronDown className="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-auto min-w-56 max-w-80">
            <FilterOptions
              filterKey={filterKey}
              filters={filters}
              names={names}
              onChange={onChange}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {remove}
    </span>
  );
}

/** A time chip: one moment, picked in the browser's own time. */
function DateFilter({
  filterKey,
  filters,
  onChange,
  trigger,
  children,
}: {
  filterKey: "from" | "to";
  filters: ChipFilters;
  onChange: (next: ChipFilters) => void;
  trigger: ReactElement;
  children: ReactNode;
}) {
  const [value, setValue] = useState(localInput(filters[filterKey]));
  const id = `audit-filter-${filterKey}`;
  return (
    <Popover
      onOpenChange={(open) => open && setValue(localInput(filters[filterKey]))}
    >
      <PopoverTrigger render={trigger}>
        {children}
        <IconChevronDown className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const parsed = Date.parse(value);
            if (!Number.isNaN(parsed))
              onChange({
                ...filters,
                [filterKey]: new Date(parsed).toISOString(),
              });
          }}
        >
          <label className="font-medium text-sm" htmlFor={id}>
            {filterKey === "from" ? "Events after" : "Events before"}
          </label>
          <Input
            id={id}
            onChange={(event) => setValue(event.target.value)}
            type="datetime-local"
            value={value}
          />
          <div>
            <Button size="sm" type="submit">
              Apply
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

const HOUR = 3_600_000;
const SINCE: { label: string; hours: number }[] = [
  { label: "Last 24 hours", hours: 24 },
  { label: "Last 7 days", hours: 24 * 7 },
  { label: "Last 30 days", hours: 24 * 30 },
];

/**
 * The chips, then Add filter, then Clear filters. `onOpen` is called when a menu that lists this
 * deployment's Bots, apps or rules is about to open, so they are asked for only when wanted.
 */
export function AuditFilterChips({
  filters,
  onChange,
  onOpen,
  labels,
  vocabulary,
  vocabularyFailed,
  nameFor,
  pickers = WHOLE_LISTS,
}: {
  filters: ChipFilters;
  onChange: (next: ChipFilters) => void;
  onOpen: () => void;
  labels: AuditFilterLabels;
  vocabulary: AuditVocabulary | undefined;
  /** Why `vocabulary` isn't here, once its read has answered; nothing while it is asked. */
  vocabularyFailed?: unknown;
  nameFor: (botId: string) => string;
  /** How the Bot and Person chips pick. Absent, from the vocabulary's whole lists. */
  pickers?: AuditPickers;
}) {
  const names: Names = {
    labels,
    vocabulary,
    vocabularyFailed,
    nameFor,
    pickers,
  };
  // The paged picker that is open: its chip stays while it is, picked from or not.
  const [picking, setPicking] = useState<ChipKey | null>(null);
  const paged = (key: ChipKey) => pickers.kind === "paged" && PICKED.has(key);
  const present = (Object.keys(FILTER_TITLES) as ChipKey[]).filter((key) => {
    const value = filters[key];
    return (
      (Array.isArray(value) ? value.length > 0 : Boolean(value)) ||
      (key === picking && paged(key))
    );
  });
  const addable = (Object.keys(FILTER_TITLES) as ChipKey[]).filter(
    (key) => !present.includes(key) && key !== "from" && key !== "to",
  );
  return (
    <>
      {present.map((key) => (
        <Chip
          filterKey={key}
          filters={filters}
          key={key}
          names={names}
          onChange={onChange}
          onOpen={onOpen}
          onPickerOpenChange={(open) =>
            setPicking((now) => (open ? key : now === key ? null : now))
          }
          pickerOpen={picking === key}
        />
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              className="border-dashed"
              onClick={onOpen}
              size="sm"
              variant="outline"
            />
          }
        >
          <IconCirclePlus />
          Add filter
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-auto min-w-52">
          {addable.map((key) =>
            // A paged filter adds its chip, open on its search: a submenu can't hold one.
            paged(key) ? (
              <DropdownMenuItem key={key} onClick={() => setPicking(key)}>
                {FILTER_TITLES[key]}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuSub key={key}>
                <DropdownMenuSubTrigger>
                  {FILTER_TITLES[key]}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-auto min-w-56 max-w-80">
                  {key === "eventType" ? (
                    TYPE_GROUPS.map((group) => (
                      <DropdownMenuItem
                        key={group.label}
                        onClick={() =>
                          onChange({ ...filters, eventType: [...group.types] })
                        }
                      >
                        {group.label}
                      </DropdownMenuItem>
                    ))
                  ) : (
                    <FilterOptions
                      filterKey={key}
                      filters={filters}
                      names={names}
                      onChange={onChange}
                    />
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ),
          )}
          {!filters.from ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Time</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-auto min-w-44">
                {SINCE.map((since) => (
                  <DropdownMenuItem
                    key={since.label}
                    onClick={() => {
                      const { to: _until, ...rest } = filters;
                      onChange({
                        ...rest,
                        from: new Date(
                          Date.now() - since.hours * HOUR,
                        ).toISOString(),
                      });
                    }}
                  >
                    {since.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Not for a chip whose picker is open with nothing picked yet: there is nothing to clear. */}
      {present.some((key) => key !== picking || filters[key]) ? (
        <Button
          className="text-muted-foreground"
          onClick={() => onChange({})}
          size="sm"
          variant="ghost"
        >
          Clear filters
        </Button>
      ) : null}
    </>
  );
}
