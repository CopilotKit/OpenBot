import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { reconnectPath } from "@/components/channels/stopped-connection-notice";
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconCpu,
  IconPlus,
} from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useConnectProviderAddress } from "@/lib/ai-connection/can-connect";
import { connectionName } from "@/lib/ai-connection/describe";
import { providerRetired } from "@/lib/ai-connection/providers";
import {
  canChoose,
  connectionOf,
  pickerGroups,
} from "@/lib/models/connections";
import {
  effortLabel,
  type ModelPick,
  offersFast,
  shownEffort,
  switchModel,
  thinks,
} from "@/lib/models/effort";
import {
  lastManualMode,
  type ManualMode,
  usePickerMode,
} from "@/lib/models/picker-mode";
import type {
  CatalogueConnection,
  ModelCatalogue,
  ModelOption,
} from "@/lib/models/queries";
import { cn } from "@/lib/utils";
import {
  AutoRow,
  CONNECT_MORE,
  ConnectionMark,
  composerAlign,
  ManualModeChoice,
  ModelMark,
  messageBox,
} from "./model-picker-parts";
import { SimplePicker } from "./model-picker-simple";

/**
 * One row of the popup: a model (on a connection, where several are connected), a thinking effort
 * for the model in use, or the heading of one connection's models, which is never picked.
 */
type Choice =
  | { kind: "model"; model: ModelOption; connection?: string }
  | {
      kind: "effort";
      /** Null is the model's own default, offered as its own row when nobody knows what it is. */
      effort: string | null;
      label: string;
    }
  | { kind: "heading"; connection: CatalogueConnection }
  /** Standard or Fast speed for the model in use, where it offers Fast mode (`speedTiers`). */
  | { kind: "speed"; fast: boolean; label: string }
  /** The heading over the speeds, under the efforts: never picked. */
  | { kind: "speed-heading" };

type ChoiceGroup = { value: "models" | "thinking"; items: Choice[] };

const sameChoice = (a: Choice, b: Choice) =>
  a.kind === "model"
    ? b.kind === "model" &&
      a.model.id === b.model.id &&
      a.connection === b.connection
    : a.kind === "effort"
      ? b.kind === "effort" && a.effort === b.effort
      : a.kind === "speed"
        ? b.kind === "speed" && a.fast === b.fast
        : a.kind === "speed-heading"
          ? b.kind === "speed-heading"
          : b.kind === "heading" && a.connection.id === b.connection.id;

/**
 * The word beside OpenBot's own model, and beside a model's own effort: quiet text at the row's end,
 * in one style on every row, so it reads on the highlighted row too (a filled tag once matched the
 * highlight and vanished). The row's own right padding keeps it clear of the check.
 */
function DefaultTag() {
  return (
    <span className="ml-auto shrink-0 pr-5 text-muted-foreground text-xs">
      Default
    </span>
  );
}

/**
 * The model a conversation's Bot answers on, and how hard it thinks, picked in the composer.
 *
 * AUTO, OR TWO WAYS TO CHOOSE, remembered on the person's account (lib/models/picker-mode.ts). An Auto
 * switch tops either popup. On, OpenBot picks: the conversation follows the default model, the popup
 * is the switch alone, and the trigger says "Auto". Off, the choice of All models or Simplified
 * unfolds under it. Simplified is a slider of five sizes on one provider, with the providers to switch
 * between over it (model-picker-simple.tsx, with Auto), and its trigger says the maker's mark and the
 * size ("Large"). All models, below, is every model and its efforts, and its trigger says the model
 * and effort ("GPT-6.1 Terra · High"), cut short in the composer so the send and dictation controls
 * keep their room. Either way the pick is the conversation's own: another conversation keeps its own,
 * and a new one starts on the default.
 *
 * In All models the popup is searchable, because a provider's own list runs to dozens,
 * newest first as the server sends it, with OpenBot's own model marked.
 *
 * PICKING A MODEL THAT TAKES NO EFFORT CLOSES IT, as a menu closes, and puts the person back in
 * the message box. Picking one that does keeps it open ON ITS EFFORTS ALONE: the models and the
 * search go, so the popup is the small "Thinking" column and nothing in it is another model.
 * Picking an effort then closes it, back to the message box. On Windows the popup once stayed open
 * on both columns after a model was picked, and the person's next click, meant for the message
 * box, landed on another model in the list: two testers ended up on a model they never chose. Esc
 * and a click outside close it too; reopened, it shows both columns again.
 *
 * TWO COLUMNS, ONE LIST, as T3 Code lays it out: the search and the models on the left, and the
 * model in use's efforts in a "Thinking" column on the right. A listbox option cannot hold a second
 * control, so the efforts are a second group of the same listbox, placed beside the models by the
 * popup's grid (the list itself is `display: contents`). One list means one keyboard model: the
 * arrows run from the models into the efforts and Enter picks either, and a screen reader hears the
 * efforts as options in a labelled group. The models scroll on their own; the efforts stay put, and
 * stay while a search is typed, since a search only ever looks for a model. A model that takes no
 * effort has no column, and the popup is one column wide.
 *
 * A PROVIDERS RAIL, with several connections: one button per connection down the popup's left
 * edge, as T3 Code's picker has its providers. The list shows the models of the one chosen there,
 * and opens on the connection in use. A search looks through every connection, each under its
 * name, so a model is found without knowing whose it is. The rail's buttons are not options: they
 * change what the list shows, and keep the focus in the search.
 *
 * Renders nothing when there is nothing to pick: a plan, a provider that could not be read, or an
 * allowlist that leaves one model.
 */
export function ModelPicker({
  catalogue,
  value,
  onChange,
  allowSingle,
  defaultModel,
  defaultPick,
  offerAuto = true,
  showValue = false,
  disabled,
  saving,
  stopped = false,
  connectMore = true,
  className,
}: {
  catalogue: ModelCatalogue | undefined;
  allowSingle?: boolean;
  /**
   * Whether the popup may offer "Connect more providers" (to whoever can connect one). Off where
   * leaving the page would lose work, as in the New Bot sheet.
   */
  connectMore?: boolean;
  defaultModel?: string;
  /**
   * The default a conversation follows when nothing is picked, whole: a Bot's own default, with its
   * effort and its connection. Auto picks exactly this, so the pick is saved as no pick and keeps
   * following it. Without it, Auto follows `defaultModel` at its own effort on the default connection.
   */
  defaultPick?: ModelPick;
  /**
   * Whether the Auto switch is offered. Off where the picker chooses a Bot's own default: there
   * "Use OpenBot's default" is the way to follow the default, and Auto would save a fixed model.
   */
  offerAuto?: boolean;
  /** The settings field displays the value on its trigger. */
  showValue?: boolean;
  value: ModelPick | undefined;
  onChange: (pick: ModelPick) => void;
  disabled?: boolean;
  /** A pick is being saved: the picker shows it and holds still until the save settles. */
  saving?: boolean;
  /**
   * The AI connection the conversation's next run would use can't run now (the model choice's
   * `stopped`): the trigger carries a warning mark until the choice changes.
   */
  stopped?: boolean;
  className?: string;
}) {
  const [mode, setMode] = usePickerMode();
  /** The mode was just chosen inside a popup: that mode's popup opens in its place. */
  const [reopen, setReopen] = useState(false);
  if (!catalogue || (!canChoose(catalogue) && !allowSingle)) return null;
  const groups = pickerGroups(catalogue);
  const fallback = connectionOf(catalogue, null);
  const grouped = groups.length > 0;

  /*
   * What Auto runs: the default model at its own effort, on the default connection. None where there
   * is no default to follow (several connections, none the default, or a default that can't run).
   */
  // A Bot's own default is followed whole, on its own connection and at its own effort.
  const autoConnection = grouped
    ? connectionOf(catalogue, defaultPick?.connection ?? null)
    : undefined;
  const autoModels = grouped
    ? autoConnection?.ready
      ? autoConnection.models
      : []
    : catalogue.models;
  const autoId =
    defaultPick?.model ??
    defaultModel ??
    fallback?.default ??
    catalogue.default;
  const autoEffort = defaultPick?.effort ?? null;
  const autoModel = offerAuto
    ? autoModels.find((model) => model.id === autoId)
    : undefined;
  const autoPick = autoModel
    ? {
        model: autoModel,
        pick: {
          model: autoModel.id,
          effort: autoEffort,
          ...(grouped && autoConnection
            ? { connection: autoConnection.id }
            : {}),
        },
      }
    : undefined;
  const isAuto =
    autoModel !== undefined &&
    value?.model === autoModel.id &&
    (!grouped || (value.connection ?? fallback?.id) === autoConnection?.id) &&
    shownEffort(autoModel, value.effort) === shownEffort(autoModel, autoEffort);

  /*
   * What shows: Auto while it is on and the pick is the default it follows. A conversation already on
   * another model shows that, in the way last used, with Auto off.
   */
  const shown: "auto" | ManualMode =
    mode === "auto" ? (isAuto ? "auto" : lastManualMode()) : mode;
  const onModeChange = (next: ManualMode) => {
    setReopen(true);
    setMode(next);
  };
  const onAuto = (on: boolean) => {
    setReopen(true);
    if (!on) {
      setMode(lastManualMode());
      return;
    }
    setMode("auto");
    // Auto is the default model: turning it on picks that, unless it is the pick already.
    if (autoPick && !isAuto) onChange(autoPick.pick);
  };
  const opening = {
    defaultOpen: reopen,
    onOpenChange: (open: boolean) => {
      if (!open) setReopen(false);
    },
  };

  const draw = ({
    connections,
    selected,
    selectedConnection,
    effort,
    fast,
    shownDefault,
  }: {
    connections: CatalogueConnection[];
    selected: ModelOption | undefined;
    selectedConnection?: string;
    effort: string | null;
    fast: boolean;
    shownDefault: string;
  }) =>
    shown === "all" ? (
      <Picker
        {...opening}
        catalogue={catalogue}
        className={className}
        connectMore={connectMore}
        connections={connections}
        defaultConnection={grouped ? fallback?.id : undefined}
        defaultModel={shownDefault}
        disabled={disabled || saving}
        effort={effort}
        fast={fast}
        onChange={onChange}
        onAuto={onAuto}
        onModeChange={onModeChange}
        selected={selected}
        selectedConnection={selectedConnection}
        showValue={showValue}
        stopped={stopped}
        autoOffered={autoPick !== undefined}
        withAuto={offerAuto}
      />
    ) : (
      <SimplePicker
        {...opening}
        autoOffered={autoPick !== undefined}
        withAuto={offerAuto}
        catalogue={catalogue}
        className={className}
        connectMore={connectMore}
        connections={connections}
        defaultConnection={grouped ? fallback?.id : undefined}
        disabled={disabled || saving}
        effort={effort}
        mode={shown}
        onAuto={onAuto}
        onChange={onChange}
        onModeChange={onModeChange}
        selected={selected}
        selectedConnection={selectedConnection}
        showValue={showValue}
        stopped={stopped}
      />
    );

  if (grouped) {
    // A provider OpenBot no longer offers is never offered: nothing on it runs, or fixes it here.
    const selectable = groups.filter((group) => !providerRetired(group));
    if (selectable.length === 0) return null;
    // Several connections: the pick's own, and nothing selected while there is no default.
    const on = value ? connectionOf(catalogue, value.connection) : undefined;
    // A stopped connection may list nothing: its pick is still named, by its id.
    const selected =
      on?.models.find((model) => model.id === value?.model) ??
      (on && !on.ready && value?.model
        ? { id: value.model, label: value.model }
        : undefined);
    return draw({
      connections: selectable,
      selected,
      selectedConnection: selected ? on?.id : undefined,
      effort: selected ? (value?.effort ?? null) : null,
      fast: selected ? value?.fast === true : false,
      shownDefault: defaultModel ?? fallback?.default ?? catalogue.default,
    });
  }
  if (!value) return null;
  const selected =
    catalogue.models.find((model) => model.id === value.model) ??
    catalogue.models.find((model) => model.id === catalogue.default);
  if (!selected) return null;
  return draw({
    connections: [],
    selected,
    effort: value.model === selected.id ? value.effort : null,
    fast: value.model === selected.id && value.fast === true,
    shownDefault: defaultModel ?? catalogue.default,
  });
}

/**
 * The search over the models and, at its right end for whoever can connect another AI, a plus to
 * Settings → AI providers → Connect another AI. Drawn inside the open popup only, so who may connect
 * is asked when the person opens the picker, not by every composer on every page. Two of the popup's
 * grid cells rather than a wrapper, since the popup styles its search as its own direct child.
 */
function SearchRow({
  effortsOnly,
  modelsColumn,
  offerConnect,
  listed,
}: {
  effortsOnly: boolean;
  modelsColumn: string;
  offerConnect: boolean;
  /** The catalogue lists its connections: a server that keeps several. */
  listed: boolean;
}) {
  const address = useConnectProviderAddress(
    offerConnect && !effortsOnly,
    listed,
  );
  const plus = offerConnect && !effortsOnly && address !== null;
  return (
    <>
      <ComboboxInput
        // On the efforts alone there is no model to search for: it stays only to keep the keys.
        className={
          effortsOnly
            ? // Out of the popup's flow, so it takes no row: as `sr-only` it still held one, a
              // blank band under the last effort.
              "pointer-events-none absolute! m-0! h-0! w-0! overflow-hidden border-0! opacity-0"
            : cn(modelsColumn, "row-start-2", plus && "mr-11!")
        }
        placeholder="Search models"
        search
        showTrigger={false}
      />
      {plus ? (
        /*
         * In the search's own cell, at its right end: not an option, so the arrows never land on
         * it, and pressing it doesn't take the focus from the search first. Tab from the search
         * reaches it, and the popup stays open. A page of its own, so it leaves the conversation as
         * a link does.
         */
        <Tooltip>
          <TooltipTrigger
            render={
              // A link that looks like the row's icon buttons: it opens a page, not an action.
              <a
                aria-label={CONNECT_MORE}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "icon" }),
                  modelsColumn,
                  "row-start-2 mt-2 mr-2 justify-self-end text-muted-foreground",
                )}
                href={address ?? undefined}
                onMouseDown={(event) => event.preventDefault()}
              />
            }
          >
            <IconPlus aria-hidden />
          </TooltipTrigger>
          <TooltipContent side="right">{CONNECT_MORE}</TooltipContent>
        </Tooltip>
      ) : null}
    </>
  );
}

/**
 * On a phone, where the "Thinking" levels sit under the models, what the two share the popup's
 * height by: how tall the models are whole (`--models-height`, however many a search or the rail
 * leaves), and how far down the popup they start (`--above-models`, under Auto, the tabs and the
 * search). Set on the list, which both groups are in. CSS alone can't give each up to what it holds
 * and the rest to the other: the grid sizes a row to its content without regard to the room.
 *
 * Measured as the group mounts and on every render of the picker after (a search, the rail, a
 * pick), in the commit, before the frame is drawn, so it never shows unshared. Not by a
 * ResizeObserver: the popup it resizes is watched by the popup's own positioning, and resizing it
 * from one observer's callback reports "ResizeObserver loop completed" as a page error.
 */
function shareOnPhone(group: HTMLElement | null) {
  const list = group?.closest<HTMLElement>("[role=listbox]");
  if (!group || !list) return;
  list.style.setProperty("--models-height", `${group.scrollHeight}px`);
  list.style.setProperty("--above-models", `${group.offsetTop}px`);
}

/** What the trigger says while several connections have no default and nothing is picked. */
const CHOOSE_A_MODEL = "Choose a model";

/** Added to the trigger's name while the connection the next run would use can't run. */
const STOPPED_SAYS = ". Its AI connection can't run now";

function Picker({
  catalogue,
  connections,
  defaultConnection,
  defaultModel,
  selected,
  selectedConnection,
  showValue,
  effort,
  fast,
  onChange,
  disabled,
  stopped,
  connectMore,
  className,
  defaultOpen,
  onOpenChange,
  onModeChange,
  onAuto,
  autoOffered,
  withAuto,
}: {
  catalogue: ModelCatalogue;
  connectMore: boolean;
  /** Several connections, the default first; empty with one, which draws no headings. */
  connections: CatalogueConnection[];
  /** The default connection's id, whose default model is tagged. */
  defaultConnection?: string;
  defaultModel: string;
  /** Undefined only while several connections have no default and nothing is picked. */
  selected: ModelOption | undefined;
  selectedConnection?: string;
  showValue: boolean;
  effort: string | null;
  /** Fast mode picked for the model in use (`ModelPick.fast`). */
  fast: boolean;
  onChange: (pick: ModelPick) => void;
  disabled?: boolean;
  stopped: boolean;
  className?: string;
  /** Opened at once: the person just switched to this mode from the other's popup. */
  defaultOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onModeChange: (mode: ManualMode) => void;
  onAuto: (on: boolean) => void;
  /** Whether Auto has a default to follow. */
  autoOffered: boolean;
  /** Whether the Auto switch is drawn at all (`offerAuto`). */
  withAuto: boolean;
}) {
  const grouped = connections.length > 0;
  const selectedTab = connections.find(({ id }) => id === selectedConnection);
  const { contains } = ComboboxPrimitive.useFilter();
  /** What is typed in the search, to say when no model matches: the efforts always do. */
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(defaultOpen);
  const trigger = useRef<HTMLButtonElement>(null);
  /** Which end of the trigger the popup lines up with, measured as it opens (`composerAlign`). */
  const [align, setAlign] = useState<"start" | "end">(
    showValue ? "start" : "end",
  );
  useLayoutEffect(() => {
    if (open) setAlign(showValue ? "start" : composerAlign(trigger.current));
  }, [open, showValue]);
  /** The models' group, measured for a phone's share of the height with the levels (`shareOnPhone`). */
  const models = useRef<HTMLDivElement | null>(null);
  const modelsGroup = useCallback((group: HTMLDivElement | null) => {
    models.current = group;
    shareOnPhone(group);
  }, []);
  // Every render: a search, the rail or a pick changes what the group holds.
  useLayoutEffect(() => shareOnPhone(models.current));
  /** A choice was just picked: the close it asks for puts focus in the message box. */
  const picked = useRef(false);
  /*
   * A model that thinks was just picked: the close that press asks for is turned down, and the
   * popup shows that model's efforts alone (`effortStep`) until it closes.
   */
  const stayOpen = useRef(false);
  const [effortStep, setEffortStep] = useState(false);
  /** The connection the rail shows the models of: the one in use, each time the popup opens. */
  const openingTab = () =>
    selectedTab?.id ??
    connections.find(({ id }) => id === defaultConnection)?.id ??
    connections[0]?.id ??
    null;
  const [tab, setTab] = useState<string | null>(() =>
    defaultOpen ? openingTab() : null,
  );
  const searching = query.trim() !== "";
  /** Shown in the list: every connection while searching, otherwise the rail's. */
  const listed =
    searching || tab === null
      ? connections
      : connections.filter((connection) => connection.id === tab);
  const current: Choice | null = useMemo(
    () =>
      selected
        ? {
            kind: "model",
            model: selected,
            ...(selectedConnection ? { connection: selectedConnection } : {}),
          }
        : null,
    [selected, selectedConnection],
  );
  /** The effort the model will run at, chosen or its own: the row that carries the check. */
  const running = shownEffort(selected, effort) ?? null;
  const groups = useMemo((): ChoiceGroup[] => {
    const models: ChoiceGroup = {
      value: "models",
      items: grouped
        ? listed.flatMap((connection): Choice[] => [
            // Its name over its models where the rail doesn't say it (one connection, or several
            // searched at once). A stopped one says why, always.
            ...(connections.length === 1 ||
            listed.length > 1 ||
            !connection.ready
              ? [{ kind: "heading", connection } as Choice]
              : []),
            ...(connection.ready
              ? connection.models.map(
                  (model): Choice => ({
                    kind: "model",
                    model,
                    connection: connection.id,
                  }),
                )
              : []),
          ])
        : catalogue.models.map((model) => ({ kind: "model", model })),
    };
    const fastOffered = offersFast(selected);
    if (
      !selected ||
      (grouped && !selectedTab) ||
      (!thinks(selected) && !fastOffered)
    )
      return [models];
    const efforts: Choice[] = thinks(selected)
      ? (selected.efforts ?? []).map((level) => ({
          kind: "effort",
          effort: level,
          label: effortLabel(level),
        }))
      : [];
    // A provider that does not say which effort is its default still has one: offer it by name.
    if (thinks(selected) && !selected.defaultEffort)
      efforts.unshift({ kind: "effort", effort: null, label: "Default" });
    // Fast mode, under the efforts, where the model offers it: off (Standard) unless picked.
    const speeds: Choice[] = fastOffered
      ? [
          { kind: "speed-heading" },
          { kind: "speed", fast: false, label: "Standard" },
          { kind: "speed", fast: true, label: "Fast" },
        ]
      : [];
    const thinking: ChoiceGroup = {
      value: "thinking",
      items: [...efforts, ...speeds],
    };
    return effortStep ? [thinking] : [models, thinking];
  }, [
    catalogue.models,
    connections,
    listed,
    grouped,
    selected,
    selectedTab,
    effortStep,
  ]);

  const matches = (model: ModelOption, typed: string) =>
    contains(model.label, typed) || contains(model.id, typed);
  const searchable = grouped
    ? connections.flatMap((connection) =>
        connection.ready ? connection.models : [],
      )
    : catalogue.models;
  const noModels =
    query.trim() !== "" && !searchable.some((model) => matches(model, query));
  const twoColumns = groups.length > 1;
  /** On the efforts alone: only the "Thinking" column shows. */
  const effortsOnly = effortStep && thinks(selected);
  /** The providers rail, down the left: with two connections or more, beside the models. */
  const rail = connections.length > 1 && !effortsOnly;
  const modelsColumn = rail ? "col-start-2" : "col-start-1";

  const effortText = running
    ? effortLabel(running)
    : showValue && thinks(selected)
      ? "Model default"
      : null;
  const label = selected?.label ?? CHOOSE_A_MODEL;
  /** Fast mode on the model in use: said last on the trigger ("GPT-6.1 Sol · High · Fast"). */
  const fastOn = fast && offersFast(selected);
  const shown = [label, effortText, fastOn ? "Fast" : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <Combobox<Choice>
      disabled={disabled}
      // A search looks for a model; the efforts belong to the model in use and stay in their column.
      // A connection's heading stays while any of its models does, and a stopped one's only unsearched.
      filter={(choice, typed) =>
        choice.kind === "effort" ||
        choice.kind === "speed" ||
        choice.kind === "speed-heading" ||
        (choice.kind === "heading"
          ? choice.connection.ready
            ? choice.connection.models.some((model) => matches(model, typed))
            : typed.trim() === ""
          : matches(choice.model, typed))
      }
      isItemEqualToValue={sameChoice}
      items={groups}
      itemToStringLabel={(choice) =>
        choice.kind === "model"
          ? choice.model.label
          : choice.kind === "heading"
            ? connectionName(choice.connection)
            : choice.kind === "speed-heading"
              ? "Speed"
              : choice.label
      }
      inputValue={query}
      onInputValueChange={setQuery}
      onOpenChange={(next, details) => {
        const keep =
          !next && stayOpen.current && details.reason === "item-press";
        stayOpen.current = false;
        if (keep) {
          setEffortStep(true);
          return;
        }
        // Opened or closed: both columns, the next time it shows.
        setEffortStep(false);
        // Opened: on the connection in use, the default's while nothing is picked.
        if (next) setTab(openingTab());
        setOpen(next);
        onOpenChange(next);
      }}
      onValueChange={(choice) => {
        if (
          !choice ||
          choice.kind === "heading" ||
          choice.kind === "speed-heading"
        )
          return;
        if (choice.kind !== "model" && !selected) return;
        stayOpen.current = choice.kind === "model" && thinks(choice.model);
        picked.current = !stayOpen.current;
        const on = (connection: string | undefined) =>
          connection ? { connection } : {};
        // Fast mode kept with an effort picked, and set by the speed rows.
        const speed = (on: boolean) => (on ? { fast: true } : {});
        onChange(
          choice.kind === "model"
            ? {
                ...switchModel(
                  {
                    model: selected?.id ?? choice.model.id,
                    effort,
                    ...speed(fastOn),
                  },
                  choice.model,
                ),
                ...on(choice.connection),
              }
            : choice.kind === "effort"
              ? {
                  model: selected?.id ?? "",
                  effort: choice.effort,
                  ...speed(fastOn),
                  ...on(selectedConnection),
                }
              : {
                  model: selected?.id ?? "",
                  effort,
                  ...speed(choice.fast),
                  ...on(selectedConnection),
                },
        );
      }}
      open={open}
      value={current}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            /*
             * Base UI's trigger rather than `ComboboxTrigger`, which draws its own larger chevron:
             * this one is a ghost button like its neighbours in the row.
             */
            <ComboboxPrimitive.Trigger
              ref={trigger}
              aria-label={`${
                !selected
                  ? CHOOSE_A_MODEL
                  : effortText
                    ? `Model: ${selected.label}, thinking: ${effortText}`
                    : `Model: ${selected.label}`
              }${fastOn ? ", Fast mode" : ""}${stopped ? STOPPED_SAYS : ""}`}
              className={cn(
                showValue
                  ? "min-w-0 w-full justify-start gap-2 px-3 font-normal"
                  : "h-8 shrink-0 gap-1 px-2 font-normal text-muted-foreground",
                className,
              )}
              data-slot="composer-model"
              render={
                <Button
                  size={showValue ? "default" : "sm"}
                  type="button"
                  variant={showValue ? "outline" : "ghost"}
                />
              }
              nativeButton
            >
              {stopped ? (
                <IconAlertTriangle
                  aria-hidden
                  className="size-4 shrink-0 text-destructive"
                />
              ) : selected ? (
                <ModelMark className="size-4" model={selected} />
              ) : (
                <IconCpu aria-hidden className="size-4 shrink-0" />
              )}
              <span
                className={cn(
                  "min-w-0 truncate text-left",
                  // In the composer the row also holds send and dictation: a name past 12rem is cut,
                  // and the tooltip says it whole.
                  showValue ? "flex-1" : "max-w-48",
                )}
              >
                {shown}
              </span>
              <IconChevronDown aria-hidden className="size-3.5 shrink-0" />
            </ComboboxPrimitive.Trigger>
          }
        />
        <TooltipContent side="top">{shown}</TooltipContent>
      </Tooltip>
      <ComboboxContent
        /*
         * Lined up with the trigger's own edge on the side it sits: a settings field's left, and in
         * the composer, where the trigger sits at the box's right end, its right. Started from the
         * composer's trigger, the popup hung about 150px past the message box.
         */
        align={align}
        className={cn(
          // A grid: the rail, the search over the models, and the efforts down the right.
          "grid grid-rows-[auto_auto_minmax(0,1fr)] *:data-[slot=input-group]:m-2 *:data-[slot=input-group]:mb-1",
          effortsOnly
            ? "w-44 grid-cols-1"
            : rail
              ? twoColumns
                ? // The rail is a mark wide, or a provider's name where it has no mark.
                  "w-[33rem] grid-cols-[minmax(3rem,auto)_minmax(0,1fr)_11rem] max-sm:grid-cols-[minmax(3rem,auto)_minmax(0,1fr)]"
                : "w-[21rem] grid-cols-[minmax(3rem,auto)_minmax(0,1fr)]"
              : twoColumns
                ? "w-[30rem] grid-cols-[minmax(0,1fr)_11rem] max-sm:grid-cols-1"
                : "w-72 grid-cols-1",
          // On a phone the efforts go under the models, so the names keep the popup's width.
          !effortsOnly &&
            twoColumns &&
            "max-sm:grid-rows-[auto_auto_minmax(0,1fr)_auto]",
        )}
        // After a pick, the message box, where the person goes next; otherwise back to the trigger.
        finalFocus={() => {
          const toMessage = picked.current;
          picked.current = false;
          return (toMessage && messageBox(trigger.current)) || true;
        }}
        side={showValue ? "bottom" : "top"}
        sideOffset={8}
        /*
         * The page's own gutter (16px, as the composer and a dialog keep from the window's edge). At
         * Base UI's default 5px the popup ran to within 4px of a phone's edge, past the composer.
         */
        collisionPadding={16}
      >
        {effortsOnly ? null : (
          // Across every column, over the search and the lists: Auto, and the ways to choose.
          <div className="col-span-full row-start-1 flex flex-col gap-3 border-b px-3 pt-3 pb-1">
            {withAuto ? (
              <AutoRow offered={autoOffered} on={false} onAuto={onAuto} />
            ) : null}
            <ManualModeChoice
              className={withAuto ? "border-t pt-3" : undefined}
              mode="all"
              onModeChange={onModeChange}
            />
          </div>
        )}
        {rail ? (
          <fieldset className="col-start-1 row-span-2 row-start-2 m-0 flex min-h-0 min-w-0 flex-col items-stretch gap-1 overflow-y-auto border-y-0 border-r border-l-0 p-1.5">
            <legend className="sr-only">AI providers</legend>
            {connections.map((connection) => {
              const shown = !searching && tab === connection.id;
              const name = connectionName(connection);
              return (
                <Tooltip key={connection.id}>
                  <TooltipTrigger
                    render={
                      <button
                        aria-label={
                          connection.ready ? name : `${name}, can't run now`
                        }
                        aria-pressed={shown}
                        className={cn(
                          "relative flex h-9 min-w-9 shrink-0 items-center justify-center rounded-lg px-1 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                          shown && "bg-muted",
                        )}
                        onClick={() => {
                          setTab(connection.id);
                          setQuery("");
                        }}
                        // The focus stays in the search, where the arrows and Enter work.
                        onMouseDown={(event) => event.preventDefault()}
                        type="button"
                      />
                    }
                  >
                    <ConnectionMark connection={connection} />
                    {connection.ready ? null : (
                      <span
                        aria-hidden
                        className="absolute top-1 right-1 size-2 rounded-full bg-destructive"
                      />
                    )}
                  </TooltipTrigger>
                  <TooltipContent side="right">{name}</TooltipContent>
                </Tooltip>
              );
            })}
          </fieldset>
        ) : null}
        <SearchRow
          effortsOnly={effortsOnly}
          listed={catalogue.connections !== undefined}
          modelsColumn={modelsColumn}
          offerConnect={connectMore}
        />
        {noModels && !effortsOnly ? (
          <p
            className={cn(
              modelsColumn,
              "row-start-3 px-3 py-6 text-center text-muted-foreground text-sm",
            )}
          >
            No models match.
          </p>
        ) : null}
        <ComboboxList className="contents">
          {(group: ChoiceGroup) =>
            group.value === "models" ? (
              <ComboboxGroup
                aria-label="Models"
                className={cn(
                  modelsColumn,
                  "no-scrollbar row-start-3 max-h-[min(20rem,calc(var(--available-height)-4rem))] min-h-0 scroll-py-1 overflow-y-auto overscroll-contain p-1.5 pt-0.5",
                )}
                items={group.items}
                key="models"
                ref={modelsGroup}
              >
                <ComboboxCollection>
                  {(choice: Choice) =>
                    choice.kind === "heading" ? (
                      // Not an option: the name of the connection the models under it are on.
                      <div
                        className="px-2.5 pt-2.5 pb-1 text-muted-foreground text-xs"
                        key={`heading-${choice.connection.id}`}
                      >
                        <span className="font-medium">
                          {connectionName(choice.connection)}
                        </span>
                        {choice.connection.ready ? null : (
                          <p className="pt-1 text-destructive">
                            {choice.connection.problem?.detail}
                          </p>
                        )}
                        {choice.connection.ready ||
                        choice.connection.owner !== "personal" ? null : (
                          // Theirs to fix: the organization's waits on an admin, in Settings.
                          <a
                            className="mt-1 inline-block text-foreground underline underline-offset-4"
                            href={reconnectPath(
                              choice.connection.id,
                              "personal",
                            )}
                          >
                            Reconnect
                          </a>
                        )}
                      </div>
                    ) : choice.kind === "model" ? (
                      <ComboboxItem
                        // `pl` only: the item keeps its own right padding, where the check sits.
                        // At least a row's height, and taller where a name takes two lines.
                        className="min-h-9 gap-2.5 py-1.5 pl-2.5"
                        key={`${choice.connection ?? ""}/${choice.model.id}`}
                        value={choice}
                      >
                        <ModelMark model={choice.model} />
                        {/*
                         * Whole words onto a second line, never cut off: on a phone the models
                         * share the popup with the Thinking column, and the Default tag beside
                         * OpenBot's own model left room for "GPT-6…" alone.
                         */}
                        {/*
                         * The name and its Default tag wrap as a pair: where both don't fit on a
                         * line, the tag goes under the name, so the name keeps the row's width and
                         * isn't broken at its hyphen ("GPT-" over "6.1" over "Terra").
                         */}
                        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span
                            className="min-w-0 break-words"
                            data-slot="model-name"
                          >
                            {choice.model.label}
                          </span>
                          {choice.model.id === defaultModel &&
                          (!grouped ||
                            choice.connection === defaultConnection) ? (
                            <DefaultTag />
                          ) : null}
                        </span>
                      </ComboboxItem>
                    ) : null
                  }
                </ComboboxCollection>
              </ComboboxGroup>
            ) : (
              <ComboboxGroup
                className={cn(
                  "min-h-0 overflow-y-auto p-1.5",
                  effortsOnly
                    ? "col-start-1 row-span-3 row-start-1"
                    : cn(
                        rail ? "col-start-3" : "col-start-2",
                        "row-span-2 row-start-2 border-l",
                        "max-sm:col-span-full max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-4 max-sm:border-t max-sm:border-l-0",
                        /*
                         * Under the models, the two share the room left under the search (S). The
                         * models keep what they hold, up to half of it (and their own 20rem); the
                         * levels take the rest, and scroll in it, never under their heading and
                         * two and a half levels. Drawn whole, a model that thinks at five levels
                         * took that room and left the models one row, in what Safari leaves a
                         * phone over the composer. Where all of it fits, nothing scrolls.
                         * `--above-models` and `--models-height` are measured (`shareOnPhone`).
                         */
                        "max-sm:max-h-[max(8.5rem,calc(var(--available-height)-var(--above-models,0px)-min(var(--models-height,0px),20rem,calc((var(--available-height)-var(--above-models,0px))/2))))] max-sm:overscroll-contain",
                      ),
                )}
                items={group.items}
                key="thinking"
              >
                {/*
                 * Headed with the model it belongs to, as the column beside a list of models. The
                 * name sits outside the label, so the group is still called "Thinking".
                 */}
                <div className="flex h-10 items-center gap-2 px-2.5">
                  <ComboboxLabel className="p-0">Thinking</ComboboxLabel>
                  <span
                    aria-hidden
                    className="ml-auto min-w-0 truncate text-muted-foreground text-xs"
                  >
                    {selected?.label}
                  </span>
                </div>
                <ComboboxCollection>
                  {(choice: Choice) =>
                    choice.kind === "effort" ? (
                      <ComboboxItem
                        // The combobox's own value is the model, so an effort says itself whether
                        // it is the one in use, and draws its own check where the model's sits.
                        aria-selected={choice.effort === running}
                        className="h-9 pl-2.5"
                        key={choice.effort ?? "default"}
                        value={choice}
                      >
                        <span className="min-w-0 truncate">{choice.label}</span>
                        {choice.effort !== null &&
                        choice.effort === selected?.defaultEffort ? (
                          <DefaultTag />
                        ) : null}
                        {choice.effort === running ? (
                          <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
                            <IconCheck />
                          </span>
                        ) : null}
                      </ComboboxItem>
                    ) : choice.kind === "speed-heading" ? (
                      // Not an option: the name over the speeds, as "Thinking" is over the efforts.
                      <div
                        className={cn(
                          "flex h-10 items-center px-2.5 text-muted-foreground text-xs",
                          thinks(selected) && "mt-1 border-t",
                        )}
                        key="speed-heading"
                      >
                        <span className="font-medium">Speed</span>
                      </div>
                    ) : choice.kind === "speed" ? (
                      <ComboboxItem
                        // As an effort: it says itself whether it is in use, and draws its own check.
                        aria-label={`Speed: ${choice.label}`}
                        aria-selected={choice.fast === fastOn}
                        className="h-9 pl-2.5"
                        key={choice.fast ? "fast" : "standard"}
                        value={choice}
                      >
                        {/*
                         * No Default tag: "Standard" says it, and beside the tag it was cut to
                         * "Standa…" in the column's width.
                         */}
                        <span className="min-w-0 truncate">{choice.label}</span>
                        {choice.fast === fastOn ? (
                          <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
                            <IconCheck />
                          </span>
                        ) : null}
                      </ComboboxItem>
                    ) : null
                  }
                </ComboboxCollection>
              </ComboboxGroup>
            )
          }
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
