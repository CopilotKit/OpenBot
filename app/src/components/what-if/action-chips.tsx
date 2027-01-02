import {
  WHAT_IF_INITIATOR_WORDS,
  WHAT_IF_INITIATORS,
  WHAT_IF_INTENT_WORDS,
  WHAT_IF_INTENTS,
  type WhatIfAction,
  type WhatIfInitiator,
  type WhatIfIntent,
  type WhatIfVocabulary,
  whatIfGroupName,
  whatIfTeamGroup,
  whatIfTeamOf,
} from "@openbot/shared/what-if";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { botChoice, personChoice } from "@/components/filters/choices";
import { PagedPicker } from "@/components/filters/paged-picker";
import { IconCheck, IconChevronDown, IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { InputGroupAddon } from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { organizationMemberPagesQueryOptions } from "@/lib/organizations/queries";
import { byToolMatch, toolMatches, toolName } from "@/lib/plugins/tool-words";
import { cn } from "@/lib/utils";
import { whatIfVocabularyBotPagesQueryOptions } from "@/lib/what-if/queries";

/**
 * One action as chips: who, what started it, and what it does. A question read by the model arrives
 * here, and every chip can be changed, so the action that is checked is the one the admin confirmed.
 *
 * Each chip holds only what this OpenBot has: its Bots, people, teams, apps and tools. The same chip
 * shape as the Audit page's filters, wrapping onto as many lines as the column needs.
 *
 * "Runs as" is a person, or anyone in one of the organization's teams. A team is chosen and shown by
 * its name and kept as `team:<id>`. Directory groups are from before there were teams: one an action
 * already names is still shown, and the ones this OpenBot lists stay under a heading of their own.
 */
export function ActionChips({
  action,
  vocabulary,
  onChange,
  pickers,
}: {
  action: WhatIfAction;
  /**
   * What the chips name things from. Where the Bots and people page (`pickers`), it holds only the
   * Bot and the person the action names, as the page knows them.
   */
  vocabulary: WhatIfVocabulary | undefined;
  onChange: (next: WhatIfAction) => void;
  /**
   * Where this OpenBot pages its Bots and people: the Bot and Runs as chips search the server a page
   * at a time, and tell the page the names of what was picked. Absent, they list the vocabulary's.
   */
  pickers?: WhatIfPickers;
}) {
  const set = (patch: Partial<WhatIfAction>) =>
    onChange({ ...action, ...patch });
  const [toolOpen, setToolOpen] = useState(false);
  const paged = pickers?.kind === "paged";
  const { bot, person, app, tool, anyoneIn, intent, detail } = chosenIn(
    action,
    vocabulary,
  );

  return (
    <div className="flex flex-wrap gap-2" data-what-if-chips>
      {paged && pickers ? (
        <PickerChips
          action={action}
          anyoneIn={anyoneIn}
          bot={bot}
          person={person}
          pickers={pickers}
          set={set}
          vocabulary={vocabulary}
        />
      ) : (
        <>
          <MenuChip
            chip="bot"
            empty={!bot}
            title="Bot"
            value={bot?.name ?? "Choose"}
          >
            <DropdownMenuRadioGroup
              onValueChange={(value) =>
                set(
                  botPatch(
                    action,
                    value,
                    vocabulary?.bots.find((entry) => entry.id === value)
                      ?.owner ?? null,
                  ),
                )
              }
              value={action.bot}
            >
              {(vocabulary?.bots ?? []).map((entry) => (
                <DropdownMenuRadioItem key={entry.id} value={entry.id}>
                  <span className="truncate">{entry.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </MenuChip>

          <MenuChip
            chip="person"
            empty={!person && !action.group}
            title="Runs as"
            value={
              anyoneIn
                ? `Anyone in ${anyoneIn}`
                : (person?.name ?? person?.email ?? "Choose")
            }
          >
            <DropdownMenuRadioGroup
              onValueChange={(value) => set(runsAsPatch(value))}
              value={runsAsValue(action)}
            >
              <DropdownMenuGroup>
                <DropdownMenuLabel>People</DropdownMenuLabel>
                {(vocabulary?.people ?? []).map((entry) => (
                  <DropdownMenuRadioItem key={entry.id} value={entry.id}>
                    <span className="truncate">
                      {entry.name ?? entry.email}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuGroup>
              {vocabulary?.teams?.length ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Anyone in a team</DropdownMenuLabel>
                    {vocabulary.teams.map((team) => (
                      <DropdownMenuRadioItem
                        key={team.id}
                        value={`group:${whatIfTeamGroup(team.id)}`}
                      >
                        <span className="truncate">{team.name}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuGroup>
                </>
              ) : null}
              {vocabulary?.groups.length ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      Anyone in a directory group
                    </DropdownMenuLabel>
                    {vocabulary.groups.map((group) => (
                      <DropdownMenuRadioItem
                        key={group}
                        value={`group:${group}`}
                      >
                        <span className="truncate">{group}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuGroup>
                </>
              ) : null}
            </DropdownMenuRadioGroup>
          </MenuChip>
        </>
      )}

      <MenuChip
        chip="initiator"
        title="Started by"
        value={WHAT_IF_INITIATOR_WORDS[action.initiator]}
      >
        <DropdownMenuRadioGroup
          onValueChange={(value) =>
            set({ initiator: value as WhatIfInitiator })
          }
          value={action.initiator}
        >
          {WHAT_IF_INITIATORS.map((kind) => (
            <DropdownMenuRadioItem key={kind} value={kind}>
              {WHAT_IF_INITIATOR_WORDS[kind]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </MenuChip>

      <MenuChip
        chip="surface"
        title="Uses"
        value={action.surface === "app" ? "A connector" : "Its computer"}
      >
        <DropdownMenuRadioGroup
          onValueChange={(value) =>
            set(surfacePatch(value === "app" ? "app" : "computer"))
          }
          value={action.surface}
        >
          <DropdownMenuRadioItem value="app">A connector</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="computer">
            Its computer
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </MenuChip>

      {action.surface === "app" ? (
        <>
          <MenuChip
            chip="app"
            empty={!app}
            title="Connector"
            value={app?.name ?? "Choose"}
          >
            <DropdownMenuRadioGroup
              onValueChange={(value) => set({ app: value, tool: "" })}
              value={action.app}
            >
              {(vocabulary?.apps ?? []).map((entry) => (
                <DropdownMenuRadioItem key={entry.id} value={entry.id}>
                  <span className="truncate">{entry.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </MenuChip>
          {/*
           * A search over the app's tools, each in words with what it changes: an app can offer
           * hundreds, and a menu listed every one by its stored name ("Gmail send email").
           */}
          <PopoverChip
            chip="tool"
            empty={!tool}
            label="Choose a tool"
            onOpenChange={setToolOpen}
            open={toolOpen}
            title="Tool"
            value={tool && app ? toolName(app.id, tool.name) : "Choose"}
          >
            {app?.tools.length ? (
              <ToolPicker
                app={app.id}
                chosen={action.tool}
                onChoose={(name) => {
                  set({ tool: name });
                  setToolOpen(false);
                }}
                tools={app.tools}
              />
            ) : (
              <p className="px-1.5 py-1 text-muted-foreground text-sm">
                {app
                  ? "This connector lists no tools."
                  : "Choose a connector first."}
              </p>
            )}
          </PopoverChip>
          {tool ? (
            <StaticChip
              title="Effect"
              value={
                tool.effect === "write" ? "Changes something" : "Only reads"
              }
            />
          ) : null}
        </>
      ) : (
        <>
          <MenuChip
            chip="intent"
            empty={!intent}
            title="Does"
            value={intent ? WHAT_IF_INTENT_WORDS[intent] : "Choose"}
          >
            <DropdownMenuRadioGroup
              onValueChange={(value) => set({ intent: value as WhatIfIntent })}
              value={action.intent}
            >
              {WHAT_IF_INTENTS.map((entry) => (
                <DropdownMenuRadioItem key={entry} value={entry}>
                  {WHAT_IF_INTENT_WORDS[entry]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </MenuChip>
          <TextChip
            chip="host"
            empty={!action.host}
            label="Web site"
            onChange={(host) => set({ host })}
            placeholder={HOST_EXAMPLE}
            title="Site"
            value={action.host}
          />
          {detail ? (
            <TextChip
              chip={detail.key}
              label={detail.title}
              onChange={(value) => set({ [detail.key]: value })}
              optional
              placeholder={detail.example}
              title={detail.title}
              value={action[detail.key]}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

/** How the Bot and Runs as chips pick where this OpenBot pages its Bots and people. */
export type WhatIfPickers = {
  kind: "paged" | "whole";
  /** The organization the people are searched in. */
  organizationId: string | undefined;
  /** Told each Bot and person picked, so the page knows their names and whose a Bot is. */
  onPickedBot: (bot: {
    id: string;
    name: string;
    owner: string | null;
  }) => void;
  onPickedPerson: (person: {
    id: string;
    name: string | null;
    email: string;
  }) => void;
};

/**
 * The Bot and Runs as chips where the Bots and people page: each opens a search over the server's
 * pages, since a menu that listed every Bot read every Bot. Teams and directory groups are short
 * lists the vocabulary still holds, listed under the people and narrowed by the same words.
 */
function PickerChips({
  action,
  vocabulary,
  bot,
  person,
  anyoneIn,
  pickers,
  set,
}: {
  action: WhatIfAction;
  vocabulary: WhatIfVocabulary | undefined;
  bot: WhatIfVocabulary["bots"][number] | undefined;
  person: WhatIfVocabulary["people"][number] | undefined;
  anyoneIn: string | null;
  pickers: WhatIfPickers;
  set: (patch: Partial<WhatIfAction>) => void;
}) {
  const [open, setOpen] = useState<"bot" | "person" | null>(null);
  return (
    <>
      <PopoverChip
        chip="bot"
        empty={!bot}
        label="Choose a Bot"
        onOpenChange={(next) => setOpen(next ? "bot" : null)}
        open={open === "bot"}
        title="Bot"
        value={bot?.name ?? "Choose"}
      >
        <BotSearch
          action={action}
          onChosen={() => setOpen(null)}
          pickers={pickers}
          set={set}
        />
      </PopoverChip>

      <PopoverChip
        chip="person"
        empty={!person && !action.group}
        label="Choose whose account it runs on"
        onOpenChange={(next) => setOpen(next ? "person" : null)}
        open={open === "person"}
        title="Runs as"
        value={
          anyoneIn
            ? `Anyone in ${anyoneIn}`
            : (person?.name ?? person?.email ?? "Choose")
        }
      >
        <PersonSearch
          action={action}
          onChosen={() => setOpen(null)}
          pickers={pickers}
          set={set}
          vocabulary={vocabulary}
        />
      </PopoverChip>
    </>
  );
}

/** The search over this OpenBot's Bots, a page at a time: the Bot chip's, and the new design's row's. */
export function BotSearch({
  action,
  pickers,
  set,
  onChosen,
}: {
  action: WhatIfAction;
  pickers: WhatIfPickers;
  set: (patch: Partial<WhatIfAction>) => void;
  onChosen: () => void;
}) {
  return (
    <PagedPicker
      label="Bots"
      noMatch={(typed) => `No Bot or owner matches “${typed}”.`}
      nothingYet="No Bots yet."
      onChoose={(option) => {
        const chosen = option as ReturnType<typeof botChoice>;
        pickers.onPickedBot({
          id: chosen.value,
          name: chosen.chip,
          owner: chosen.owner?.id ?? null,
        });
        if (chosen.owner && !action.person && !action.group)
          pickers.onPickedPerson(chosen.owner);
        set(botPatch(action, chosen.value, chosen.owner?.id ?? null));
        onChosen();
      }}
      placeholder="Search Bots or owners"
      queryFor={whatIfVocabularyBotPagesQueryOptions}
      selected={action.bot ? [action.bot] : []}
      toOptions={(page) => page.bots.map(botChoice)}
    />
  );
}

/**
 * The search over the people an action can run as, a page at a time, with the organization's teams
 * and directory groups (short lists the vocabulary still holds) under them, narrowed by the same words.
 */
export function PersonSearch({
  action,
  vocabulary,
  pickers,
  set,
  onChosen,
}: {
  action: WhatIfAction;
  vocabulary: WhatIfVocabulary | undefined;
  pickers: WhatIfPickers;
  set: (patch: Partial<WhatIfAction>) => void;
  onChosen: () => void;
}) {
  return (
    <PagedPicker
      extras={runsAsGroups(vocabulary)
        .filter((group) => group.kind !== "people")
        .map(({ heading, options }) => ({ heading, options }))}
      label="People, teams and directory groups"
      noMatch={(typed) => `Nobody in this organization matches “${typed}”.`}
      nothingYet="Nobody here yet."
      onChoose={(option) => {
        if (!option.value.startsWith("group:"))
          pickers.onPickedPerson({
            id: option.value,
            name: option.detail ? option.label : null,
            email: option.detail ?? option.label,
          });
        set(runsAsPatch(option.value));
        onChosen();
      }}
      pagedHeading="People"
      placeholder="Search people, teams or groups"
      queryFor={(search) =>
        organizationMemberPagesQueryOptions(
          pickers.organizationId ?? "",
          search,
        )
      }
      selected={runsAsValue(action) ? [runsAsValue(action)] : []}
      toOptions={(page) => page.members.map(personChoice)}
    />
  );
}

/** What the action names, as this OpenBot knows it, and what its computer action needs besides. */
export function chosenIn(
  action: WhatIfAction,
  vocabulary: WhatIfVocabulary | undefined,
) {
  const bot = vocabulary?.bots.find((entry) => entry.id === action.bot);
  const person = vocabulary?.people.find((entry) => entry.id === action.person);
  const app = vocabulary?.apps.find((entry) => entry.id === action.app);
  const tool = app?.tools.find((entry) => entry.name === action.tool);
  /*
   * Until the vocabulary arrives a team has no name to show, and saying it no longer exists would be
   * a claim nothing supports yet.
   */
  const anyoneIn = !action.group
    ? null
    : vocabulary
      ? whatIfGroupName(action.group, vocabulary)
      : whatIfTeamOf(action.group) === null
        ? action.group
        : "a team";
  const intent = action.intent as WhatIfIntent | "";
  return {
    bot,
    person,
    app,
    tool,
    anyoneIn,
    intent,
    detail: detailFor(intent),
  };
}

/** The one more thing a computer action can name, by what it does: a command, a file or a control. */
function detailFor(intent: WhatIfIntent | "") {
  return intent === "run_command"
    ? ({ key: "command", title: "Command", example: "rm -rf build" } as const)
    : intent === "read_file" ||
        intent === "write_file" ||
        intent === "download_file" ||
        intent === "list_files"
      ? ({ key: "file", title: "File", example: "reports/q3.csv" } as const)
      : intent === "activate" || intent === "type"
        ? ({
            key: "label",
            title: "Button or field",
            example: "Submit",
          } as const)
        : null;
}

/** A site a computer action might open, as the Site field's example. */
export const HOST_EXAMPLE = "www.linkedin.com";

/** The Bot chosen, and, where nobody is named yet, its owner: a Bot runs on its owner's account. */
export function botPatch(
  action: WhatIfAction,
  bot: string,
  owner: string | null,
): Partial<WhatIfAction> {
  return {
    bot,
    ...(!action.person && !action.group && owner ? { person: owner } : {}),
  };
}

/** Runs as, as one value: a person's id, or `group:` and a team or directory group. */
export function runsAsValue(action: WhatIfAction): string {
  return action.group ? `group:${action.group}` : action.person;
}

export function runsAsPatch(value: string): Partial<WhatIfAction> {
  return value.startsWith("group:")
    ? { person: "", group: value.slice(6) }
    : { person: value, group: "" };
}

/** What the action uses, and the fields of the other kind cleared. */
export function surfacePatch(
  surface: "app" | "computer",
): Partial<WhatIfAction> {
  return surface === "app"
    ? { surface: "app", intent: "", host: "", label: "", command: "", file: "" }
    : { surface: "computer", app: "", tool: "" };
}

/**
 * Who an action can run as, under their headings: the people the vocabulary lists (none where this
 * OpenBot pages them), anyone in one of the organization's teams, anyone in a directory group.
 */
export function runsAsGroups(vocabulary: WhatIfVocabulary | undefined): {
  kind: "people" | "teams" | "groups";
  heading: string;
  options: { value: string; label: string }[];
}[] {
  return [
    {
      kind: "people" as const,
      heading: "People",
      options: (vocabulary?.people ?? []).map((entry) => ({
        value: entry.id,
        label: entry.name ?? entry.email,
      })),
    },
    {
      kind: "teams" as const,
      heading: "Anyone in a team",
      options: (vocabulary?.teams ?? []).map((team) => ({
        value: `group:${whatIfTeamGroup(team.id)}`,
        label: team.name,
      })),
    },
    {
      kind: "groups" as const,
      heading: "Anyone in a directory group",
      options: (vocabulary?.groups ?? [])
        .filter((group) => whatIfTeamOf(group) === null)
        .map((group) => ({ value: `group:${group}`, label: group })),
    },
  ].filter((group) => group.options.length > 0);
}

/**
 * One of an app's tools, from a search over them: each in the words every list of tools uses
 * (`toolName`), with whether it changes something. Narrowed by `toolMatches`, so the words shown and
 * the stored name both find it. A listbox the box's arrow keys move through, as `PagedPicker` is.
 */
export function ToolPicker({
  app,
  tools,
  chosen,
  onChoose,
}: {
  app: string;
  tools: WhatIfVocabulary["apps"][number]["tools"];
  chosen: string;
  onChoose: (name: string) => void;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState("");
  // By name, and while searching, those found by name first (`byToolMatch`).
  const shown = byToolMatch(
    app,
    tools
      .filter((tool) =>
        toolMatches(app, { name: tool.name, description: "" }, typed),
      )
      .map((tool) => ({
        ...tool,
        description: "",
        label: toolName(app, tool.name),
      }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    typed,
  );
  // It opens on the tool chosen now, in view.
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      shown.findIndex((tool) => tool.name === chosen),
    ),
  );
  const current = Math.min(active, shown.length - 1);
  useEffect(() => {
    // After the popup has its size and place, or there is nothing to scroll yet.
    const frame = requestAnimationFrame(() =>
      list.current
        ?.querySelector(`[data-index="${current}"]`)
        ?.scrollIntoView?.({ block: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [current]);
  return (
    <div className="flex flex-col gap-2">
      <SearchInput
        aria-activedescendant={
          current >= 0 ? `${id}-option-${current}` : undefined
        }
        aria-autocomplete="list"
        aria-controls={`${id}-list`}
        aria-expanded
        aria-label="Search tools"
        className="h-8"
        onChange={(event) => {
          setTyped(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (shown.length === 0) return;
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((current + step + shown.length) % shown.length);
          } else if (event.key === "Enter") {
            event.preventDefault();
            const tool = shown[current];
            if (tool) onChoose(tool.name);
          }
        }}
        placeholder="Search tools"
        role="combobox"
        value={typed}
      >
        <InputGroupAddon>
          <IconSearch />
        </InputGroupAddon>
      </SearchInput>
      <div
        aria-label="Tools"
        className="max-h-64 overflow-y-auto"
        id={`${id}-list`}
        ref={list}
        role="listbox"
      >
        {shown.length === 0 ? (
          <p className="px-1.5 py-1 text-muted-foreground text-sm">
            {`No tool matches “${typed.trim()}”.`}
          </p>
        ) : (
          shown.map((tool, index) => (
            // Focus stays in the box (aria-activedescendant); its keys choose, and so does a press.
            // biome-ignore lint/a11y/useKeyWithClickEvents: chosen with the box's keys, which keep focus.
            <div
              aria-selected={tool.name === chosen}
              className={cn(
                "flex min-w-0 cursor-default select-none items-center gap-3 rounded-md px-1.5 py-1 text-sm",
                index === current && "bg-accent text-accent-foreground",
              )}
              data-index={index}
              id={`${id}-option-${index}`}
              key={tool.name}
              onClick={() => onChoose(tool.name)}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => {
                if (index !== current) setActive(index);
              }}
              role="option"
              tabIndex={-1}
            >
              {/* Whole, onto a second line: two actions can differ only in their last word. */}
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {tool.label}
              </span>
              <span className="shrink-0 text-muted-foreground text-xs">
                {tool.effect === "write" ? "Changes" : "Reads"}
              </span>
              {/* The one chosen now, ticked as the Bot and Runs as pickers tick theirs. */}
              <IconCheck
                aria-hidden
                className={cn(
                  "size-4 shrink-0",
                  tool.name === chosen ? "opacity-100" : "opacity-0",
                )}
              />
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/** A chip that opens a search to choose one value from. */
function PopoverChip({
  chip,
  title,
  value,
  label,
  empty,
  open,
  onOpenChange,
  children,
}: {
  chip: string;
  title: string;
  value: string;
  /** What the search is called to a screen reader. */
  label: string;
  empty?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <span className={cn(CHIP, chipTone(empty))} data-what-if-chip={chip}>
      <Popover onOpenChange={onOpenChange} open={open}>
        <PopoverTrigger
          render={<Button className="font-normal" size="sm" variant="ghost" />}
        >
          <ChipText title={title} value={value} />
          <IconChevronDown className="text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label={label}
          className="w-72 max-w-[calc(100vw-2rem)] p-2"
        >
          {children}
        </PopoverContent>
      </Popover>
    </span>
  );
}

const CHIP = "inline-flex items-center rounded-lg text-secondary-foreground";

function chipTone(empty: boolean | undefined) {
  // A chip still to fill is drawn as a gap, the way Add filter is: a dashed outline, no fill.
  return empty
    ? "border border-border border-dashed bg-transparent"
    : "bg-secondary";
}

function ChipText({ title, value }: { title: string; value: string }) {
  return (
    <>
      <span className="text-muted-foreground">{title}:</span>
      <span className="max-w-48 truncate">{value}</span>
    </>
  );
}

/** A chip that opens a list to choose one value from. */
function MenuChip({
  chip,
  title,
  value,
  empty,
  children,
}: {
  chip: string;
  title: string;
  value: string;
  empty?: boolean;
  children: ReactNode;
}) {
  return (
    <span className={cn(CHIP, chipTone(empty))} data-what-if-chip={chip}>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button className="font-normal" size="sm" variant="ghost" />}
        >
          <ChipText title={title} value={value} />
          <IconChevronDown className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-80 w-auto min-w-56 max-w-80">
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

/** A chip that only states something, such as the effect the app gives a tool. */
function StaticChip({ title, value }: { title: string; value: string }) {
  return (
    <span
      className={cn(CHIP, "h-7 gap-1 bg-secondary/60 px-2.5 text-[0.8rem]")}
      data-what-if-chip="effect"
    >
      <ChipText title={title} value={value} />
    </span>
  );
}

/** A chip that takes a few words: the site, a label, a command or a path. */
function TextChip({
  chip,
  title,
  label,
  value,
  placeholder,
  optional = false,
  empty,
  onChange,
}: {
  chip: string;
  title: string;
  label: string;
  value: string;
  placeholder: string;
  optional?: boolean;
  empty?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const id = useId();
  return (
    <span className={cn(CHIP, chipTone(empty))} data-what-if-chip={chip}>
      <Popover
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setDraft(value);
        }}
        open={open}
      >
        <PopoverTrigger
          render={<Button className="font-normal" size="sm" variant="ghost" />}
        >
          <ChipText
            title={title}
            value={value || (optional ? "Any" : "Enter")}
          />
          <IconChevronDown className="text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent className="w-72">
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              onChange(draft.trim());
              setOpen(false);
            }}
          >
            <label className="font-medium text-sm" htmlFor={id}>
              {label}
              {optional ? (
                <span className="ms-1 font-normal text-muted-foreground">
                  (optional)
                </span>
              ) : null}
            </label>
            <Input
              autoComplete="off"
              id={id}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={placeholder}
              value={draft}
            />
            <div>
              <Button size="sm" type="submit">
                Apply
              </Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
    </span>
  );
}
