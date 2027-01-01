import {
  WHAT_IF_INITIATOR_WORDS,
  WHAT_IF_INITIATORS,
  WHAT_IF_INTENT_WORDS,
  WHAT_IF_INTENTS,
  type WhatIfAction,
  type WhatIfInitiator,
  type WhatIfIntent,
  type WhatIfVocabulary,
} from "@openbot/shared/what-if";
import { type ReactNode, useState } from "react";
import { IconCheck, IconChevronDown } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { toolName } from "@/lib/plugins/tool-words";
import {
  BotSearch,
  botPatch,
  chosenIn,
  HOST_EXAMPLE,
  PersonSearch,
  runsAsGroups,
  runsAsPatch,
  runsAsValue,
  surfacePatch,
  ToolPicker,
  type WhatIfPickers,
} from "./action-chips";

/**
 * One action as the new design draws it: a short pick list per part (the design's what-if scene,
 * "Action" and "Destination" each a list with a tick on the chosen row), in place of today's chips.
 * Every part the chips offer is here, set the same way (action-chips.tsx holds what each choice
 * changes), so the action checked is the same one.
 *
 * A part with a short, fixed list (what started it, what it uses, what a computer does, and the
 * connector) is a list to pick from. One that can run to thousands (the Bot and whose account it runs
 * on, where this OpenBot pages them, and a connector's tools) is one row that opens the same search
 * the chip opens. A site, a command, a file or a control's name is typed, as a field.
 */
export function ActionRows({
  action,
  vocabulary,
  onChange,
  pickers,
}: {
  action: WhatIfAction;
  vocabulary: WhatIfVocabulary | undefined;
  onChange: (next: WhatIfAction) => void;
  pickers: WhatIfPickers;
}) {
  const set = (patch: Partial<WhatIfAction>) =>
    onChange({ ...action, ...patch });
  const paged = pickers.kind === "paged";
  const { bot, person, app, tool, anyoneIn, intent, detail } = chosenIn(
    action,
    vocabulary,
  );
  const [open, setOpen] = useState<"bot" | "person" | "tool" | null>(null);
  const opener = (part: "bot" | "person" | "tool") => ({
    open: open === part,
    onOpenChange: (next: boolean) => setOpen(next ? part : null),
  });
  const runsAs = anyoneIn
    ? `Anyone in ${anyoneIn}`
    : (person?.name ?? person?.email ?? null);

  return (
    <div className="flex flex-col" data-what-if-rows>
      <PageSection title="Bot">
        {paged ? (
          <SearchRow
            label="Choose a Bot"
            part="bot"
            value={bot?.name ?? null}
            {...opener("bot")}
          >
            <BotSearch
              action={action}
              onChosen={() => setOpen(null)}
              pickers={pickers}
              set={set}
            />
          </SearchRow>
        ) : (
          <PickList
            chosen={action.bot}
            onPick={(value) =>
              set(
                botPatch(
                  action,
                  value,
                  vocabulary?.bots.find((entry) => entry.id === value)?.owner ??
                    null,
                ),
              )
            }
            options={(vocabulary?.bots ?? []).map((entry) => ({
              value: entry.id,
              label: entry.name,
            }))}
            part="bot"
          />
        )}
      </PageSection>

      <PageSection title="Runs as">
        {paged ? (
          <SearchRow
            label="Choose whose account it runs on"
            part="person"
            value={runsAs}
            {...opener("person")}
          >
            <PersonSearch
              action={action}
              onChosen={() => setOpen(null)}
              pickers={pickers}
              set={set}
              vocabulary={vocabulary}
            />
          </SearchRow>
        ) : (
          runsAsGroups(vocabulary).map((group) => (
            <PickList
              chosen={runsAsValue(action)}
              heading={group.kind === "people" ? undefined : group.heading}
              key={group.kind}
              onPick={(value) => set(runsAsPatch(value))}
              options={group.options}
              part="person"
            />
          ))
        )}
      </PageSection>

      <PageSection title="Started by">
        <PickList
          chosen={action.initiator}
          onPick={(value) => set({ initiator: value as WhatIfInitiator })}
          options={WHAT_IF_INITIATORS.map((kind) => ({
            value: kind,
            label: WHAT_IF_INITIATOR_WORDS[kind],
          }))}
          part="initiator"
        />
      </PageSection>

      <PageSection title="Uses">
        <PickList
          chosen={action.surface}
          onPick={(value) =>
            set(surfacePatch(value === "app" ? "app" : "computer"))
          }
          options={[
            { value: "app", label: "A connector" },
            { value: "computer", label: "Its computer" },
          ]}
          part="surface"
        />
      </PageSection>

      {action.surface === "app" ? (
        <>
          <PageSection title="Connector">
            <PickList
              chosen={action.app}
              onPick={(value) => set({ app: value, tool: "" })}
              options={(vocabulary?.apps ?? []).map((entry) => ({
                value: entry.id,
                label: entry.name,
              }))}
              part="app"
            />
          </PageSection>
          {/*
           * A search over the connector's tools, each in words with what it changes: a connector can
           * offer hundreds. What the chosen one changes is said under its name.
           */}
          <PageSection title="Tool">
            <SearchRow
              description={
                tool
                  ? tool.effect === "write"
                    ? "Changes something"
                    : "Only reads"
                  : undefined
              }
              label="Choose a tool"
              part="tool"
              value={tool && app ? toolName(app.id, tool.name) : null}
              {...opener("tool")}
            >
              {app?.tools.length ? (
                <ToolPicker
                  app={app.id}
                  chosen={action.tool}
                  onChoose={(name) => {
                    set({ tool: name });
                    setOpen(null);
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
            </SearchRow>
          </PageSection>
        </>
      ) : (
        <>
          <PageSection title="Does">
            <PickList
              chosen={intent}
              onPick={(value) => set({ intent: value as WhatIfIntent })}
              options={WHAT_IF_INTENTS.map((entry) => ({
                value: entry,
                label: WHAT_IF_INTENT_WORDS[entry],
              }))}
              part="intent"
            />
          </PageSection>
          <PageSection title="Site">
            <TextField
              label="Web site"
              onChange={(host) => set({ host })}
              part="host"
              placeholder={HOST_EXAMPLE}
              value={action.host}
            />
          </PageSection>
          {detail ? (
            <PageSection title={detail.title}>
              <TextField
                label={`${detail.title} (optional)`}
                onChange={(value) => set({ [detail.key]: value })}
                part={detail.key}
                placeholder={detail.example}
                value={action[detail.key]}
              />
            </PageSection>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * A short list to pick one from: a row each, the chosen one pressed, with the design's tick and its
 * name in the heavier weight (what-if.css). Each row is `data-row="<part>-<value>"`.
 */
function PickList({
  part,
  options,
  chosen,
  onPick,
  heading,
}: {
  part: string;
  options: { value: string; label: string }[];
  chosen: string;
  onPick: (value: string) => void;
  /** A second list in one part (Runs as' teams) says what it lists. */
  heading?: string;
}) {
  return (
    <>
      {heading ? (
        <p className="mt-3 text-muted-foreground text-sm" data-what-if-heading>
          {heading}
        </p>
      ) : null}
      <PageRows className="what-if-picks">
        {options.map((option) => {
          const on = option.value === chosen;
          return (
            <Item
              aria-pressed={on}
              data-row={`${part}-${option.value}`}
              key={option.value}
              onClick={() => onPick(option.value)}
              render={<button type="button" />}
              size="sm"
            >
              <ItemContent className="min-w-0">
                <ItemTitle>{option.label}</ItemTitle>
              </ItemContent>
              <ItemActions>
                {on ? <IconCheck aria-hidden className="what-if-tick" /> : null}
              </ItemActions>
            </Item>
          );
        })}
      </PageRows>
    </>
  );
}

/**
 * A trigger's props without the trigger's own `data-slot`, for an `Item` drawn as the trigger: the
 * Item then keeps its own slot (`item`), as every row does (tests/item-keeps-its-slot.test.ts).
 */
function withoutTriggerSlot<T extends object>({
  "data-slot": _triggerSlot,
  ...rest
}: T & { "data-slot"?: string }) {
  return rest;
}

/** One row that opens a search to choose from, naming what is chosen now. */
function SearchRow({
  part,
  label,
  value,
  description,
  open,
  onOpenChange,
  children,
}: {
  part: string;
  /** The search's name, and the row's until something is chosen. */
  label: string;
  value: string | null;
  description?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <PageRows className="what-if-picks">
      <Popover onOpenChange={onOpenChange} open={open}>
        <PopoverTrigger
          render={(props) => (
            <Item
              // A row of the list, not the popover's own trigger: without the trigger's slot, the
              // Item keeps its own, which is what the page lays its rows out by.
              {...withoutTriggerSlot(props)}
              data-empty={value ? undefined : "true"}
              data-row={part}
              render={<button type="button" />}
              size="sm"
            />
          )}
        >
          <ItemContent className="min-w-0">
            <ItemTitle>{value ?? label}</ItemTitle>
            {description ? (
              <ItemDescription>{description}</ItemDescription>
            ) : null}
          </ItemContent>
          <ItemActions>
            <IconChevronDown aria-hidden className="what-if-tick" />
          </ItemActions>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label={label}
          className="w-72 max-w-[calc(100vw-2rem)] p-2"
        >
          {children}
        </PopoverContent>
      </Popover>
    </PageRows>
  );
}

/** A few typed words: the site, or a command, a file or a control's name. */
function TextField({
  part,
  label,
  value,
  placeholder,
  onChange,
}: {
  part: string;
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <Input
      aria-label={label}
      autoComplete="off"
      data-row={part}
      // Kept as typed, spaces and all, and trimmed on leaving the field, as the chip's Apply trims.
      onBlur={() => {
        if (value.trim() !== value) onChange(value.trim());
      }}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      value={value}
    />
  );
}
