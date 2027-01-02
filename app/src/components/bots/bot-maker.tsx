import { Dialog } from "@base-ui/react/dialog";
import { Radio } from "@base-ui/react/radio";
import { PROVIDER_BRANDS } from "@openbot/shared/ai-provider-brands";
import {
  BOT_TEMPLATES,
  type BotTemplate,
  type BotTemplateCategory,
} from "@openbot/shared/bot-templates";
import {
  DEFAULT_BOT_ENGINE,
  reachedThroughMastra,
  summaryFor,
} from "@openbot/shared/harnesses";
import { type FinishName, finishNamed } from "@openbot/tokens/finishes";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  FRAMEWORKS_SENTENCE,
  MARKED,
} from "@/components/agents/custom-agent-cta";
import { HarnessMark } from "@/components/agents/harness-mark";
import {
  commandList,
  movedWords,
} from "@/components/agents/template-skill-words";
import {
  FinishPicker,
  FinishPickerTrigger,
  firstFreeFinish,
} from "@/components/bots/finish-picker";
import { ConnectorsPageLink } from "@/components/connections/connectors-page-link";
import {
  IconAiMagic,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconDeviceDesktop,
  IconLayoutGrid,
  IconLink,
  IconLock,
  IconSearch,
  IconStack2,
  IconUsers,
  IconX,
} from "@/components/icons";
import { ReadOnlyNotice } from "@/components/licence/read-only";
import { ConnectorTile } from "@/components/plugins/connector-tile";
import { RoutinesAppHint } from "@/components/routines/routines-app-hint";
import { RadioGroup } from "@/components/ui/radio-group";
import { SearchInput } from "@/components/ui/search-input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { agentFormSchema, agentInputFrom } from "@/lib/agents/form";
import {
  TRUSTED_GUIDANCE_SETUP,
  TRUSTED_GUIDANCE_WORDS,
} from "@/lib/agents/framework-docs";
import { ISOLATION_NOT_ALLOWED } from "@/lib/agents/isolation";
import {
  createAgentMutationOptions,
  duplicateAgentMutationOptions,
  updateAgentMutationOptions,
} from "@/lib/agents/mutations";
import {
  BLANK_INSTRUCTIONS,
  CONNECTION_OPTIONS,
  copyName,
  declaredFramework,
  defaultInstructions,
  giveNewBotApps,
  INSTRUCTIONS_MAX,
  NAME_MAX,
  nameIssue,
  poweredBy,
  type Runtime,
  templateName,
  tidyName,
} from "@/lib/agents/new-bot";
import {
  type AgentProfile,
  agentListQueryOptions,
  testAgentConnection,
} from "@/lib/agents/queries";
import { announce } from "@/lib/announce";
import type { UpdateBotRequest } from "@/lib/api/generated/model";
import { giveableAppsQueryOptions } from "@/lib/app-access/queries";
import { appsQueryOptions } from "@/lib/apps/queries";
import { useCopiedInstructions } from "@/lib/bot-determined/copied-instructions";
import { replaceBotInstructionsMutationOptions } from "@/lib/bot-determined/mutations";
import { type MakerStart, rememberBorn, returnFocusTo } from "@/lib/bot-maker";
import {
  matchingTemplates,
  offeredCategories,
} from "@/lib/bot-templates/library";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { botFinish } from "@/lib/finish";
import { useReadOnly } from "@/lib/licence/read-only";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { pickerGroups } from "@/lib/models/connections";
import { botDefaultFor, type ModelPick } from "@/lib/models/effort";
import {
  type ModelCatalogue,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import {
  offerTemplateSkills,
  placeTemplateSkills,
} from "@/lib/skills/mutations";
import { skillListQueryOptions } from "@/lib/skills/queries";
import {
  changeView,
  motionQuiet,
  viewTransitions,
} from "@/lib/view-transition";
import { queryClient } from "@/query-client";

/*
 * NEW BOT IN THE NEW DESIGN: one small dialog with a home screen (About) and a sub-screen for each
 * choice on it, as the design draws it (Templates, Model, Connect an agent, Who can use this Bot,
 * Connectors & computer). The logic is today's sheet's, kept in one place (lib/agents/new-bot.ts):
 * a Bot runs on OpenBot unless an agent is connected, apps left off are taken back after it is made,
 * a template's skills go on it as they do today.
 *
 * Escape is Back, one level at a time: Connect returns to Model, a framework to Connect, a template's
 * details to Browse templates and that to Templates, a sub-screen to About, the palette closes on
 * About, and About closes the dialog. A sub-screen returns focus to the row that opened it, and
 * closing returns it to what opened the dialog (else the + that makes a Bot).
 *
 * WHAT TODAY'S SHEET SAID IS KEPT, in the dialog's own rows and notes: the note when built-in
 * hosting is off, what a template needs and the skills it brings, each framework with its mark and
 * its sentence and the docs to set it up, the note for an agent opened from a link, whose account a
 * connector uses, the Routines hint, the Default model's help, and the template library with its
 * search, categories and each template's details (Browse templates).
 */

type Screen =
  | "about"
  | "templates"
  | "browse"
  | "template"
  | "model"
  | "connect"
  | "framework"
  | "sharing"
  | "resources";

/** Each screen's title; a template's details are titled by the template. */
const TITLES: Record<Screen, string> = {
  about: "New Bot",
  templates: "Templates",
  browse: "Browse templates",
  template: "Template",
  model: "Model",
  connect: "Connect an agent",
  framework: "Framework",
  sharing: "Who can use this Bot?",
  resources: "Connectors & computer",
};

/**
 * The screen under each deeper one, and the control on it that opened the deeper one: Escape and
 * Back go there and focus that control. A screen left out sits under About.
 */
const PARENT: Partial<Record<Screen, { screen: Screen; focus: string }>> = {
  connect: { screen: "model", focus: "connect" },
  framework: { screen: "connect", focus: "framework" },
  browse: { screen: "templates", focus: "browse" },
};

/** The model list's row for following OpenBot's default model: a model choice, not an organization. */
const FOLLOW_DEFAULT_MODEL = "default";

/** How the Bot runs: on OpenBot with its default or a chosen model, or as an agent somebody runs. */
type Hosting =
  | { kind: "default" }
  | { kind: "model"; key: string; pick: ModelPick; label: string }
  | { kind: "agent"; harness: string };

type Visibility = "private" | "public";

/** One model the Model screen offers, under its maker. */
type ModelRow = { key: string; label: string; pick: ModelPick };

/**
 * The models a Bot can run on, grouped by who makes them, from the catalogue the server gives
 * (every AI connection's, the default first). A model listed by two connections is offered once.
 */
function makerGroups(
  catalogue: ModelCatalogue | undefined,
): { maker: string; models: ModelRow[] }[] {
  if (!catalogue) return [];
  const groups = pickerGroups(catalogue);
  const sources =
    groups.length > 0
      ? groups.map((group) => ({ id: group.id, models: group.models }))
      : [{ id: null, models: catalogue.models }];
  const seen = new Set<string>();
  const byMaker = new Map<string, ModelRow[]>();
  for (const source of sources) {
    for (const model of source.models) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      const maker =
        (model.vendor &&
          (PROVIDER_BRANDS as Record<string, { name: string }>)[model.vendor]
            ?.name) ||
        "Other models";
      const rows = byMaker.get(maker) ?? [];
      rows.push({
        key: `${source.id ?? ""}|${model.id}`,
        label: model.label,
        pick: {
          model: model.id,
          effort: null,
          ...(source.id ? { connection: source.id } : {}),
        },
      });
      byMaker.set(maker, rows);
    }
  }
  return [...byMaker].map(([maker, models]) => ({ maker, models }));
}

/** The model a Bot was made on, as the Model screen offers it, for a duplicate. */
function hostingOf(
  source: AgentProfile,
  catalogue: ModelCatalogue | undefined,
): Hosting {
  const saved = source.defaultModel?.model;
  if (!saved) return { kind: "default" };
  for (const group of makerGroups(catalogue)) {
    const row = group.models.find((model) => model.pick.model === saved);
    if (row) return { kind: "model", ...row };
  }
  return {
    kind: "model",
    key: `|${saved}`,
    label: saved,
    pick: { model: saved, effort: source.defaultModel?.effort ?? null },
  };
}

/** The Bot made, or made from a copy, with what the person chose. */
export type BotMakerProps = {
  open: boolean;
  onClose: () => void;
  /** The new Bot's id, so the caller can take the person to it. */
  onCreated: (agentId: string) => void;
  /** Fill it in from a template, as the library's Use template does. */
  template?: BotTemplate;
  /** An agent's address from a link: the dialog starts on that agent, its address filled in. */
  agentAddress?: string;
  /** Make a copy of this Bot (one that runs on OpenBot), as Duplicate Bot does. */
  copyFrom?: AgentProfile;
  /** What opened it, given focus back on close. */
  opener?: HTMLElement | null;
  /** The screen it opens on, when not About: the template library or a template's details. */
  startOn?: MakerStart;
};

export function BotMaker(props: BotMakerProps) {
  const { open, onClose } = props;
  const backRef = useRef<() => void>(() => onClose());
  const created = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  // What had focus as it opened, for the way back.
  if (open && !wasOpen.current)
    opener.current =
      props.opener ??
      (typeof document === "undefined"
        ? null
        : (document.activeElement as HTMLElement | null));
  wasOpen.current = open;

  return (
    <Dialog.Root
      onOpenChange={(next, details) => {
        if (next) return;
        // Escape is Back, one level at a time; About's Back closes it.
        if (details.reason === "escape-key") backRef.current();
        else onClose();
      }}
      open={open}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="bot-maker-backdrop" />
        <Dialog.Popup
          className="bot-maker"
          finalFocus={() => {
            if (created.current) {
              created.current = false;
              return false;
            }
            return returnFocusTo(opener.current) ?? true;
          }}
          id="botBuilder"
          initialFocus={() =>
            document.getElementById("newName") ??
            document.querySelector<HTMLElement>("#botBuilder .mk-top button")
          }
        >
          <MakerFlow
            {...props}
            onBorn={() => {
              created.current = true;
            }}
            registerBack={(back) => {
              backRef.current = back;
            }}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function MakerFlow({
  onClose,
  onCreated,
  template: startTemplate,
  agentAddress,
  copyFrom,
  startOn,
  registerBack,
  onBorn,
}: BotMakerProps & {
  registerBack: (back: () => void) => void;
  onBorn: () => void;
}) {
  const readOnly = useReadOnly();
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const personal = capabilities?.edition === "personal";
  /*
   * Assumed available while the answer loads, as today's sheet does, so the common deployment never
   * sees the option flash; the server refuses the create either way.
   */
  const builtInAvailable = capabilities?.builtInBots ?? true;
  const isolationAvailable = !personal && (capabilities?.isolatedBots ?? false);
  const { data: mine } = useQuery(myCapabilitiesQueryOptions());
  const isolationAllowed = mine?.capabilities.isolatedComputers !== false;
  const { data: catalogue } = useQuery(modelCatalogueQueryOptions());
  const botList = useQuery(agentListQueryOptions()).data;
  const bots = botList ?? [];
  const giveable = useQuery(giveableAppsQueryOptions()).data ?? [];
  const turnedOn = useQuery({ ...appsQueryOptions(), enabled: personal });
  const createAgent = useMutation(createAgentMutationOptions(queryClient));
  const duplicate = useMutation(duplicateAgentMutationOptions(queryClient));
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const replaceInstructions = useMutation(
    replaceBotInstructionsMutationOptions(queryClient),
  );
  const ids = useId();
  const paletteId = `${ids}-palette`;

  const connecting = agentAddress !== undefined;
  const [screen, setScreen] = useState<Screen>(startOn?.screen ?? "about");
  /** The row on About a sub-screen was opened from, focused again on the way back. */
  const [returnTo, setReturnTo] = useState<string>("");
  const [name, setName] = useState(() =>
    copyFrom
      ? copyName(copyFrom.name, bots)
      : startTemplate
        ? templateName(startTemplate.name, bots)
        : "",
  );
  const [nameError, setNameError] = useState<string>();
  /*
   * A copy's Instructions are what its original is told, never its What it does in their place:
   * filled in once they are known (`useCopiedInstructions`), and the text they were filled with kept
   * to tell an edit from none.
   */
  const copied = useCopiedInstructions(copyFrom);
  const copiedText = useRef<string | null>(null);
  const [instructions, setInstructions] = useState(() =>
    copyFrom ? "" : (startTemplate?.instructions ?? ""),
  );
  useEffect(() => {
    if (!copyFrom || !copied.known || copiedText.current !== null) return;
    copiedText.current = copied.text;
    setInstructions(copied.text);
  }, [copyFrom, copied.known, copied.text]);
  /** A copy whose instructions New Bot can't change yet: they come with it, read-only. */
  const instructionsKept = copyFrom !== undefined && copied.home === "own";
  /** The seed the new Bot is drawn from until it has its own: only its finish shows. */
  const [seed] = useState(() => `new-bot:${ids}`);
  const [finish, setFinish] = useState<FinishName>(() =>
    copyFrom
      ? botFinish(copyFrom.avatarSeed, copyFrom.finish).finish.name
      : (startTemplate?.finish ?? firstFree(bots)),
  );
  /** Whether the person chose a colour: a template no longer changes it. */
  const [customColor, setCustomColor] = useState(copyFrom !== undefined);
  /*
   * Where the name and the colour came from, so the person's list arriving after the dialog opened
   * (a cold cache) still makes a copy's or a template's name free, and the default colour one none of
   * their Bots uses, without ever replacing what the person typed or chose.
   */
  const nameFrom = useRef<"copy" | "template" | "person">(
    copyFrom ? "copy" : startTemplate ? "template" : "person",
  );
  const finishFrom = useRef<"default" | "set">(
    copyFrom || startTemplate ? "set" : "default",
  );
  const hostingFrom = useRef<"copy" | "set">(copyFrom ? "copy" : "set");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [template, setTemplate] = useState<BotTemplate | undefined>(
    startTemplate,
  );
  /** What the form held before the first template filled it, given back when it is removed. */
  const stash = useRef<{
    name: string;
    instructions: string;
    finish: FinishName;
  } | null>(
    startTemplate
      ? { name: "", instructions: "", finish: firstFree(bots) }
      : null,
  );
  const [hosting, setHosting] = useState<Hosting>(() =>
    copyFrom
      ? hostingOf(copyFrom, catalogue)
      : connecting || !builtInAvailable
        ? { kind: "agent", harness: "byo-url" }
        : { kind: "default" },
  );
  // The person's list arrived: a name or colour the dialog chose is chosen again against it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the list itself changes
  useEffect(() => {
    if (!botList) return;
    if (nameFrom.current === "copy" && copyFrom)
      setName(copyName(copyFrom.name, botList));
    if (nameFrom.current === "template" && template)
      setName(templateName(template.name, botList));
    if (finishFrom.current === "default") setFinish(firstFree(botList));
  }, [botList]);
  // The catalogue arrived: a copy's model is named as the Model screen names it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the catalogue itself changes
  useEffect(() => {
    if (catalogue && copyFrom && hostingFrom.current === "copy")
      setHosting(hostingOf(copyFrom, catalogue));
  }, [catalogue]);
  /** Browse templates: what is typed, the category chosen, and the template whose details show. */
  const [templateSearch, setTemplateSearch] = useState(
    startOn?.screen === "browse" ? (startOn.search ?? "") : "",
  );
  const [templateCategory, setTemplateCategory] =
    useState<BotTemplateCategory | null>(
      startOn?.screen === "browse" ? (startOn.category ?? null) : null,
    );
  const [viewing, setViewing] = useState<BotTemplate | undefined>(
    startOn?.screen === "template" ? startOn.template : undefined,
  );
  const [harness, setHarness] = useState("byo-url");
  const [endpoint, setEndpoint] = useState(agentAddress ?? "");
  const [secret, setSecret] = useState("");
  /** The address and key the last Use agent reached, so Create needn't dial it again. */
  const [verified, setVerified] = useState<{ endpoint: string; key: string }>();
  const [connectError, setConnectError] = useState<Failure>();
  const [checking, setChecking] = useState(false);
  // Every new Bot starts private, a copy too: who may use it is chosen for the copy, never inherited.
  const [visibility, setVisibility] = useState<Visibility>("private");
  /** Every app starts off (David's call): the person turns on what this Bot may use. */
  const [given, setGiven] = useState<Set<string>>(
    () => new Set([ALWAYS_ON_APP]),
  );
  const [isolated, setIsolated] = useState(copyFrom?.isolated ?? false);
  const [failure, setFailure] = useState<Failure>();
  const [creating, setCreating] = useState(false);
  // A copy isn't made before its original's instructions are known.
  const busy =
    creating || checking || (copyFrom !== undefined && !copied.known);
  const body = useRef<HTMLDivElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  /** The control a screen change should focus, once the new screen is drawn. */
  const focusNext = useRef<string | null>(null);
  /** Guards a second Create while the first is under way. */
  const pressing = useRef(false);

  const go = (to: Screen, focus?: string) => {
    if (screen === "about" && to !== "about") setReturnTo(focus ?? to);
    focusNext.current =
      to === "about" ? (focus ?? returnTo) : (focus ?? "screen");
    setPaletteOpen(false);
    setScreen(to);
  };

  const back = () => {
    const parent = PARENT[screen];
    if (parent) return go(parent.screen, parent.focus);
    if (screen === "template" && viewing)
      return go("browse", `template:${viewing.id}`);
    if (screen === "about") {
      if (paletteOpen) {
        setPaletteOpen(false);
        trigger.current?.focus();
        return;
      }
      onClose();
      return;
    }
    go("about");
  };
  registerBack(back);

  // The new screen's first control, or the row that opened the screen, takes focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the screen changes
  useLayoutEffect(() => {
    const want = focusNext.current;
    if (!want) return;
    focusNext.current = null;
    const scope = body.current?.closest<HTMLElement>("#botBuilder");
    if (!scope) return;
    const target =
      want === "screen"
        ? (scope.querySelector<HTMLElement>(
            '.mk-body [role="radio"][aria-checked="true"]',
          ) ??
          scope.querySelector<HTMLElement>(
            ".mk-body :is(button, input, select, textarea, [role=radio], [role=switch]):not([disabled])",
          ))
        : want === "name"
          ? nameField.current
          : scope.querySelector<HTMLElement>(`[data-make="${want}"]`);
    (target ?? scope.querySelector<HTMLElement>("[data-make=close]"))?.focus({
      preventScroll: true,
    });
    target?.scrollIntoView?.({ block: "nearest" });
  }, [screen]);

  // A sub-screen starts at its top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the screen changes
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [screen]);

  /* ---------- Templates ---------- */

  const chooseTemplate = (next: BotTemplate) => {
    stash.current ??= { name, instructions, finish };
    setTemplate(next);
    nameFrom.current = "template";
    setName(templateName(next.name, bots));
    setNameError(undefined);
    setInstructions(next.instructions);
    if (!customColor) {
      finishFrom.current = "set";
      setFinish(next.finish);
    }
  };

  /** The chip's ×: the template's text goes, anything the person wrote stays. */
  const removeTemplate = () => {
    if (!template) return;
    const previous = stash.current ?? {
      name: "",
      instructions: "",
      finish: firstFree(bots),
    };
    if (instructions === template.instructions)
      setInstructions(previous.instructions);
    if (name === template.name || name === templateName(template.name, bots))
      setName(previous.name);
    nameFrom.current = "person";
    if (!customColor) {
      finishFrom.current = "default";
      setFinish(previous.finish);
    }
    stash.current = null;
    setTemplate(undefined);
    focusNext.current = "name";
    // Redrawn on the same screen: focus the name, as the chip itself is gone.
    window.requestAnimationFrame(() =>
      nameField.current?.focus({ preventScroll: true }),
    );
  };

  /* ---------- Connect ---------- */

  const mastra = reachedThroughMastra(harness);
  const endpointIssue =
    endpoint.trim() === ""
      ? "Enter your agent's address."
      : agentFormSchema.shape.endpoint.safeParse(endpoint).error?.issues[0]
          ?.message;

  /** Use agent: the address is checked from the server, then About shows the agent. */
  const chooseAgent = async () => {
    if (endpointIssue) {
      setConnectError({ message: endpointIssue });
      document.getElementById("mkAddress")?.focus();
      return;
    }
    setConnectError(undefined);
    // A Mastra server has no AG-UI route; the create proves the address against Mastra's own API.
    if (!mastra) {
      setChecking(true);
      const verdict = await testAgentConnection(
        endpoint.trim(),
        secret,
      ).finally(() => setChecking(false));
      if (!verdict.ok) {
        setConnectError(verdict.reason);
        document.getElementById("mkAddress")?.focus();
        return;
      }
      setVerified({ endpoint: endpoint.trim(), key: secret });
    }
    setHosting({ kind: "agent", harness });
    go("about", "model");
  };

  /* ---------- Create ---------- */

  const runtime: Runtime =
    hosting.kind === "agent"
      ? { kind: "managed", harness: hosting.harness }
      : { kind: "builtin" };

  const showNameError = (said: string) => {
    setNameError(said);
    if (screen !== "about") go("about", "name");
    window.requestAnimationFrame(() => {
      nameField.current?.focus({ preventScroll: true });
      nameField.current?.scrollIntoView?.({ block: "nearest" });
    });
  };

  const create = async () => {
    if (pressing.current || readOnly) return;
    const tidy = tidyName(name);
    const issue = nameIssue(tidy, bots);
    if (issue) return showNameError(issue);
    setName(tidy);
    setFailure(undefined);
    pressing.current = true;
    setCreating(true);
    try {
      const managed = runtime.kind === "managed";
      if (managed) {
        // An address not yet reached from the server is checked now, as Use agent would.
        const fresh =
          verified?.endpoint === endpoint.trim() && verified.key === secret;
        if (endpointIssue) {
          setConnectError({ message: endpointIssue });
          go("connect");
          return;
        }
        if (!fresh && !reachedThroughMastra(runtime.harness)) {
          const verdict = await testAgentConnection(endpoint.trim(), secret);
          if (!verdict.ok) {
            setConnectError(verdict.reason);
            go("connect");
            return;
          }
        }
      }
      const isolatedNow =
        isolated && isolationAvailable && isolationAllowed && !managed;
      const agent = copyFrom
        ? await makeCopy(copyFrom, tidy, isolatedNow)
        : await makeNew(tidy, managed, isolatedNow);
      if (!agent) return;
      born(agent.id, tidy);
    } catch (error) {
      if (runtime.kind === "managed" && reachedThroughMastra(runtime.harness)) {
        setConnectError(
          failureOf(error, "Couldn't reach a Mastra server at that address."),
        );
        go("connect");
      } else {
        setFailure(failureOf(error, "Couldn't create the Bot."));
      }
    } finally {
      pressing.current = false;
      setCreating(false);
    }
  };

  const makeNew = async (
    tidy: string,
    managed: boolean,
    isolatedNow: boolean,
  ) => {
    const framework = declaredFramework(
      managed && runtime.kind === "managed"
        ? runtime.harness
        : DEFAULT_BOT_ENGINE,
    );
    const agent = await createAgent.mutateAsync({
      ...agentInputFrom({
        name: tidy,
        title: poweredBy(runtime),
        roleDescription:
          instructions.trim() ||
          (managed ? defaultInstructions(tidy, runtime) : BLANK_INSTRUCTIONS),
        visibility: personal ? "private" : visibility,
        endpoint: managed ? endpoint.trim() : "",
        authValue: managed ? secret : "",
        isolated: isolatedNow,
      }),
      finish,
      // None of the person's apps until they turn one on below (`settle`).
      connectedApps: "none",
      ...(framework ? { harness: framework } : {}),
      ...(!managed && hosting.kind === "model"
        ? { defaultModel: botDefaultFor(hosting.pick, catalogue) }
        : {}),
    });
    await settle(agent.id);
    return agent;
  };

  /**
   * A copy: the server copies the Bot (never its key, its grants or its sharing) with none of the
   * person's apps, then the copy is changed to what the dialog says where that differs, and given
   * the apps turned on.
   */
  const makeCopy = async (
    source: AgentProfile,
    tidy: string,
    isolatedNow: boolean,
  ) => {
    const copy = await duplicate.mutateAsync(source.id);
    /*
     * The server copies the original's instructions as they are. Only an edit is sent, where the copy
     * keeps them: its INSTRUCTIONS.md, or What it does for a Bot that runs on it. Never What it does
     * for a Bot whose instructions are kept apart from it, which would change its description and
     * leave what it is told as it was.
     */
    const told = instructions.trim();
    const edited = told !== (copiedText.current ?? "").trim();
    const roleDescription = told || BLANK_INSTRUCTIONS;
    const wanted = hosting.kind === "model" ? hosting.pick.model : null;
    const change = {
      ...(copy.name !== tidy ? { name: tidy } : {}),
      ...(edited &&
      copied.home === "description" &&
      copy.roleDescription !== roleDescription
        ? { roleDescription }
        : {}),
      ...((copy.finish ?? null) !== finish ? { finish } : {}),
      ...(!personal && copy.visibility !== visibility ? { visibility } : {}),
      ...(copy.isolated !== isolatedNow ? { isolated: isolatedNow } : {}),
      ...((copy.defaultModel?.model ?? null) !== wanted
        ? {
            defaultModel:
              hosting.kind === "model"
                ? botDefaultFor(hosting.pick, catalogue)
                : null,
          }
        : {}),
    };
    if (Object.keys(change).length > 0) {
      try {
        // At least one field, which is what the request's type asks for.
        await update.mutateAsync({
          agentId: copy.id,
          input: change as UpdateBotRequest,
        });
      } catch (error) {
        // The copy exists: it still opens, and the person is told what didn't change.
        toast.add({
          type: "error",
          title: `The copy was made as ${copy.name}, but its changes weren't saved.`,
          description: failureSaid(
            failureOf(error, "Change them in its Setup."),
          ),
        });
      }
    }
    if (edited && told && copied.home === "file") {
      try {
        await replaceInstructions.mutateAsync({ botId: copy.id, text: told });
      } catch (error) {
        toast.add({
          type: "error",
          title: `The copy was made as ${copy.name}, but its instructions weren't saved.`,
          description: failureSaid(
            failureOf(error, "Change them in its INSTRUCTIONS.md."),
          ),
        });
      }
    }
    await settle(copy.id);
    return copy;
  };

  /** The apps as the person left them, then the template's skills, once the Bot exists. */
  const settle = async (agentId: string) => {
    if (!personal)
      await giveNewBotApps(
        agentId,
        giveable.filter((app) => given.has(app.key)),
      );
    const skills = template?.skills ?? [];
    if (skills.length > 0)
      void offerTemplateSkills(queryClient, agentId, skills)
        .catch(() =>
          toast.add({
            type: "error",
            title: `The ${template?.name} template's skills weren't added.`,
            description: "Add them on the Bot's Skills page.",
          }),
        )
        .finally(() =>
          queryClient.invalidateQueries({ queryKey: pluginKeys.all }),
        );
    else void queryClient.invalidateQueries({ queryKey: pluginKeys.all });
  };

  /** The Bot exists: the orb carries over to its first view, and the composer takes focus. */
  const born = (agentId: string, tidy: string) => {
    rememberBorn(agentId, template);
    onBorn();
    birth(() => {
      onClose();
      onCreated(agentId);
    });
    announce(`${tidy} created. Start a conversation.`);
    focusComposer();
  };

  /* ---------- Drawing ---------- */

  const counted = giveable.filter(
    (app) => app.key !== ALWAYS_ON_APP && given.has(app.key),
  ).length;
  const resourcesSaid =
    (counted === 0 ? "None" : String(counted)) +
    (isolated && isolationAvailable && hosting.kind !== "agent"
      ? " · Isolated"
      : "");
  const hostingSaid =
    hosting.kind === "default"
      ? "Default"
      : hosting.kind === "model"
        ? hosting.label
        : frameworkName(hosting.harness);
  const drawn = finishNamed(finish);

  let content: ReactNode;
  let footer: ReactNode = null;
  if (readOnly) {
    content = (
      <ReadOnlyNotice what="You can't make or connect a Bot right now." />
    );
  } else if (screen === "about") {
    content = (
      <>
        {agentAddress !== undefined ? (
          // Opened from an agent's link: the address it gave, and what comes next.
          <div className="mk-note" data-note="agent-link">
            <b>Connect your own agent</b>
            <span className="mk-address">{agentAddress}</span>
            <small>
              Name the Bot, then choose your agent's framework and check its
              address.
            </small>
          </div>
        ) : null}
        <div className="mk-identity">
          <FinishPickerTrigger
            className="mk-avatar"
            controls={paletteId}
            expanded={paletteOpen}
            finish={finish}
            name={name || "New Bot"}
            onToggle={() => setPaletteOpen((now) => !now)}
            ref={trigger}
            seed={seed}
            size={56}
          />
          <div className="mk-identity-field">
            <label htmlFor="newName">Name</label>
            <input
              aria-describedby={nameError ? "mkNameError" : undefined}
              aria-invalid={nameError ? true : undefined}
              autoComplete="off"
              id="newName"
              maxLength={NAME_MAX}
              onChange={(event) => {
                nameFrom.current = "person";
                setName(event.target.value);
                setNameError(undefined);
              }}
              placeholder="Name your Bot"
              ref={nameField}
              required
              type="text"
              value={name}
            />
            {nameError ? (
              <span className="mk-error" id="mkNameError" role="alert">
                {nameError}
              </span>
            ) : null}
          </div>
        </div>
        {paletteOpen ? (
          <FinishPicker
            className="mk-palette"
            id={paletteId}
            onChoose={(next) => {
              // A new colour shows on the orb with the palette still open; the chosen one again closes it.
              if (next === finish) {
                setPaletteOpen(false);
                trigger.current?.focus();
                return;
              }
              finishFrom.current = "set";
              setFinish(next);
              setCustomColor(true);
            }}
            onClose={() => {
              setPaletteOpen(false);
              trigger.current?.focus();
            }}
            value={finish}
          />
        ) : null}
        <div className="mk-notes">
          <div>
            <label htmlFor="newGuide">Instructions</label>
            {template ? (
              <button
                aria-label={`Remove ${template.name} template`}
                className="mk-chip"
                data-make="detach"
                onClick={removeTemplate}
                type="button"
              >
                {template.name}
                <IconX aria-hidden />
              </button>
            ) : (
              <small>Optional</small>
            )}
          </div>
          {template ? <TemplateNote template={template} /> : null}
          {instructionsKept ? (
            <small className="mk-hint" data-note="kept" id="mkKeptNote">
              These instructions come with the copy.
            </small>
          ) : null}
          <textarea
            aria-describedby={
              template
                ? "mkTemplateNote"
                : instructionsKept
                  ? "mkKeptNote"
                  : undefined
            }
            id="newGuide"
            maxLength={INSTRUCTIONS_MAX}
            onChange={(event) => setInstructions(event.target.value)}
            placeholder="What should this Bot do?"
            readOnly={
              instructionsKept || (copyFrom !== undefined && !copied.known)
            }
            rows={4}
            value={instructions}
          />
        </div>
        <div className="mk-options">
          {!copyFrom ? (
            <NavRow
              detail={hostingSaid}
              icon={<IconStack2 aria-hidden />}
              id="model"
              label={hosting.kind === "agent" ? "Connected agent" : "Model"}
              onOpen={() => go("model")}
            />
          ) : hosting.kind !== "agent" ? (
            <NavRow
              detail={hostingSaid}
              icon={<IconStack2 aria-hidden />}
              id="model"
              label="Model"
              onOpen={() => go("model")}
            />
          ) : null}
          <NavRow
            detail={personal ? "All" : resourcesSaid}
            icon={<IconLayoutGrid aria-hidden />}
            id="resources"
            label="Connectors & computer"
            onOpen={() => go("resources")}
          />
        </div>
        {!builtInAvailable ? (
          <p className="mk-explanation mk-policy" data-note="hosting">
            An admin must turn on built-in hosting before you can run a Bot
            here.
          </p>
        ) : null}
        {failure ? (
          <p className="mk-error mk-failure" role="alert">
            {failureSaid(failure)}
          </p>
        ) : null}
      </>
    );
    footer = (
      <>
        {!personal ? (
          <button
            aria-label={`Who can use this Bot, ${visibility === "public" ? "Organization" : "Private"}`}
            className="mk-text mk-share"
            data-make="sharing"
            disabled={busy}
            onClick={() => go("sharing")}
            type="button"
          >
            {visibility === "public" ? (
              <IconUsers aria-hidden />
            ) : (
              <IconLock aria-hidden />
            )}
            {visibility === "public" ? "Organization" : "Private"}
            <IconChevronDown aria-hidden />
          </button>
        ) : null}
        <button
          aria-disabled={busy || undefined}
          className="mk-save"
          data-make="save"
          type="submit"
        >
          {creating ? "Creating…" : "Create Bot"}
        </button>
      </>
    );
  } else if (screen === "templates") {
    content = (
      <RadioGroup
        aria-labelledby="mkTitle"
        className="mk-catalog"
        onValueChange={(value) => {
          const next = BOT_TEMPLATES.find((one) => one.id === value);
          if (next) chooseTemplate(next);
        }}
        value={template?.id ?? ""}
      >
        {BOT_TEMPLATES.map((one) => (
          <Choice
            detail={one.summary}
            key={one.id}
            leading={
              <BotOrb
                finish={one.finish}
                name={one.name}
                seed={`template:${one.id}`}
                size={32}
              />
            }
            onPick={() => {
              if (template?.id !== one.id) chooseTemplate(one);
              go("about");
            }}
            title={one.name}
            value={one.id}
          />
        ))}
      </RadioGroup>
    );
    content = (
      <>
        {content}
        <div className="mk-options mk-browse-all">
          <NavRow
            detail=""
            icon={<IconSearch aria-hidden />}
            id="browse"
            label="Browse all"
            onOpen={() => go("browse")}
          />
        </div>
      </>
    );
  } else if (screen === "browse") {
    const shown = matchingTemplates(
      BOT_TEMPLATES,
      templateSearch,
      templateCategory,
    );
    const typed = templateSearch.trim();
    content = (
      <>
        <SearchInput
          aria-label="Search templates"
          autoComplete="off"
          className="mk-search"
          id="mkTemplateSearch"
          onChange={(event) => setTemplateSearch(event.target.value)}
          placeholder="Search templates"
          value={templateSearch}
        />
        <fieldset aria-label="Categories" className="mk-filters">
          {offeredCategories(BOT_TEMPLATES).map((name) => (
            <button
              aria-pressed={templateCategory === name}
              className="mk-filter"
              key={name}
              onClick={() =>
                setTemplateCategory(templateCategory === name ? null : name)
              }
              type="button"
            >
              {name}
            </button>
          ))}
        </fieldset>
        <p aria-live="polite" className="mk-count">
          {`${shown.length} ${shown.length === 1 ? "template" : "templates"}`}
        </p>
        {shown.length > 0 ? (
          <ul aria-label="Templates" className="mk-catalog mk-list">
            {shown.map((one) => (
              <li key={one.id}>
                <button
                  className="mk-choice"
                  data-make={`template:${one.id}`}
                  onClick={() => {
                    setViewing(one);
                    go("template", "useTemplate");
                  }}
                  type="button"
                >
                  <BotOrb
                    finish={one.finish}
                    name={one.name}
                    seed={`template:${one.id}`}
                    size={32}
                  />
                  <span>
                    <b>{one.name}</b>
                    <small>{one.summary}</small>
                  </span>
                  <IconChevronRight aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mk-explanation mk-empty">
            {templateCategory && typed
              ? `No template in ${templateCategory} matches “${typed}”. Clear the search or the category to see more.`
              : typed
                ? `No template matches “${typed}”. Clear the search to see them all.`
                : `No templates in ${templateCategory ?? "the library"} yet.`}
          </p>
        )}
      </>
    );
  } else if (screen === "template" && viewing) {
    content = <TemplateDetails template={viewing} />;
    footer = (
      <button
        className="mk-save"
        data-make="useTemplate"
        onClick={() => {
          if (template?.id !== viewing.id) chooseTemplate(viewing);
          // Back on About, focus on the template's chip.
          go("about", "detach");
        }}
        type="button"
      >
        Use template
      </button>
    );
  } else if (screen === "model") {
    const groups = makerGroups(catalogue);
    const chosen =
      hosting.kind === "default"
        ? FOLLOW_DEFAULT_MODEL
        : hosting.kind === "model"
          ? hosting.key
          : "";
    const pickModel = (value: string) => {
      hostingFrom.current = "set";
      if (value === FOLLOW_DEFAULT_MODEL)
        return setHosting({ kind: "default" });
      for (const group of groups) {
        const row = group.models.find((model) => model.key === value);
        if (row) setHosting({ kind: "model", ...row });
      }
    };
    content = (
      <RadioGroup
        aria-labelledby="mkTitle"
        className="mk-catalog"
        onValueChange={(value) => pickModel(String(value))}
        value={chosen}
      >
        {builtInAvailable ? (
          <Choice
            detail="Follow the default model."
            leading={<IconAiMagic aria-hidden />}
            onPick={() => {
              pickModel(FOLLOW_DEFAULT_MODEL);
              go("about");
            }}
            title="OpenBot's default"
            value={FOLLOW_DEFAULT_MODEL}
          />
        ) : null}
        {copyFrom ? null : (
          <ConnectRow
            chosen={hosting.kind === "agent" ? hostingSaid : ""}
            onOpen={() => go("connect")}
          />
        )}
        {builtInAvailable
          ? groups.map((group) => (
              <div key={group.maker} role="presentation">
                <h3>{group.maker}</h3>
                {group.models.map((model) => (
                  <Choice
                    key={model.key}
                    onPick={() => {
                      pickModel(model.key);
                      go("about");
                    }}
                    title={model.label}
                    value={model.key}
                  />
                ))}
              </div>
            ))
          : null}
      </RadioGroup>
    );
    if (builtInAvailable)
      content = (
        <>
          <p className="mk-explanation" id="mkModelHelp">
            New conversations with this Bot start on this model. You can change
            it later in its Setup.
          </p>
          {content}
        </>
      );
  } else if (screen === "framework") {
    content = (
      <RadioGroup
        aria-labelledby="mkTitle"
        className="mk-catalog"
        onValueChange={(value) => {
          setHarness(String(value));
          setConnectError(undefined);
        }}
        value={harness}
      >
        {CONNECTION_OPTIONS.map((one) => (
          <Choice
            detail={summaryFor(one)}
            key={one.id}
            leading={<HarnessMark id={one.mark} name={one.name} />}
            onPick={() => {
              setHarness(one.id);
              setConnectError(undefined);
              go("connect", "framework");
            }}
            title={frameworkName(one.id)}
            value={one.id}
          />
        ))}
      </RadioGroup>
    );
  } else if (screen === "connect") {
    content = (
      <div className="mk-fields">
        <div className="mk-options mk-framework">
          <NavRow
            detail={frameworkName(harness)}
            icon={
              <HarnessMark
                id={
                  CONNECTION_OPTIONS.find((one) => one.id === harness)?.mark ??
                  null
                }
                name={frameworkName(harness)}
              />
            }
            id="framework"
            label="Framework"
            onOpen={() => go("framework")}
          />
        </div>
        <div>
          <label htmlFor="mkAddress">Agent address</label>
        </div>
        <input
          aria-describedby="mkIssue"
          aria-invalid={connectError ? true : undefined}
          autoComplete="off"
          id="mkAddress"
          inputMode="url"
          onChange={(event) => {
            setEndpoint(event.target.value);
            setConnectError(undefined);
          }}
          placeholder={
            mastra
              ? "https://your-mastra-server.example.com"
              : "https://your-agent.example.com/ag-ui"
          }
          spellCheck={false}
          type="url"
          value={endpoint}
        />
        {connectError ? (
          <span className="mk-error" id="mkIssue" role="alert">
            {failureSaid(connectError)}
          </span>
        ) : (
          <small className="mk-hint" id="mkIssue">
            {mastra
              ? "The address of your Mastra server. OpenBot's server has to reach it."
              : "Any agent that speaks AG-UI. OpenBot's server has to reach it."}
          </small>
        )}
        <FrameworkDocsHint harness={harness} />
        <div>
          <label htmlFor="mkKey">Key</label>
          <small>Optional</small>
        </div>
        <input
          autoComplete="off"
          id="mkKey"
          onChange={(event) => {
            setSecret(event.target.value);
            setConnectError(undefined);
          }}
          placeholder="Bearer …"
          type="password"
          value={secret}
        />
        <small className="mk-hint">
          Sent as an Authorization header with every request, and stored
          encrypted.
        </small>
      </div>
    );
    footer = (
      <button
        aria-disabled={checking || undefined}
        className="mk-save"
        data-make="useAgent"
        type="submit"
      >
        {checking ? "Checking…" : "Use agent"}
      </button>
    );
  } else if (screen === "sharing") {
    content = (
      <RadioGroup
        aria-labelledby="mkTitle"
        className="mk-catalog"
        onValueChange={(value) => setVisibility(value as Visibility)}
        value={visibility}
      >
        <Choice
          detail="Only you can see and use this Bot."
          leading={<IconLock aria-hidden />}
          onPick={() => {
            setVisibility("private");
            go("about");
          }}
          title="Private"
          value="private"
        />
        <Choice
          detail={
            isolated && isolationAvailable
              ? "Everyone in your organization can use this Bot, including its files and sign-ins."
              : "Everyone in your organization can use this Bot."
          }
          leading={<IconUsers aria-hidden />}
          onPick={() => {
            setVisibility("public");
            go("about");
          }}
          title="Organization"
          value="public"
        />
      </RadioGroup>
    );
  } else {
    content = (
      <>
        <p className="mk-explanation">
          {/* The Connectors page linked, closing New Bot so it shows: never where it sits. */}
          {personal ? (
            <>
              Every connector you turn on is available to every Bot. Manage them
              on <ConnectorsPageLink onFollow={onClose} />.
            </>
          ) : (
            <>
              Choose which accounts this Bot can use. Add accounts in Settings
              under{" "}
              <ConnectorsPageLink onFollow={onClose}>
                Connectors
              </ConnectorsPageLink>
              .
            </>
          )}
          {personal ? null : (
            // Today's line, kept: a connector never carries the account of whoever set it up.
            <span className="block" data-note="asker-account">
              It always uses the account of whoever is asking.
            </span>
          )}
        </p>
        {personal ? (
          <ul aria-label="Connectors it can use" className="mk-every">
            {(turnedOn.data ?? []).map((server) => (
              <li className="mk-switch" key={server.id}>
                <ConnectorTile
                  appId={server.id}
                  logo={server.logo}
                  look="glyph"
                  name={server.title}
                />
                <span>
                  <b>{server.title}</b>
                  {server.id === ALWAYS_ON_APP ? (
                    <small>
                      <RoutinesAppHint />
                    </small>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          giveable.map((app) => (
            <Toggle
              checked={given.has(app.key)}
              detail={
                app.key === ALWAYS_ON_APP ? <RoutinesAppHint /> : undefined
              }
              icon={
                <ConnectorTile
                  appId={app.key}
                  logo={app.logo}
                  look="glyph"
                  name={app.displayName}
                />
              }
              id={`mkApp-${app.key}`}
              key={app.key}
              label={app.displayName}
              onChange={(on) =>
                setGiven((now) => {
                  const next = new Set(now);
                  if (on) next.add(app.key);
                  else next.delete(app.key);
                  return next;
                })
              }
            />
          ))
        )}
        {isolationAvailable && hosting.kind !== "agent" ? (
          <div className="mk-space">
            <Toggle
              checked={isolated && isolationAllowed}
              detail={
                isolationAllowed
                  ? "This Bot runs on its own computer at extra cost. People who use it share its files and sign-ins."
                  : ISOLATION_NOT_ALLOWED
              }
              disabled={!isolationAllowed}
              icon={<IconDeviceDesktop aria-hidden />}
              id="mkIsolated"
              label="Isolated computer"
              onChange={setIsolated}
            />
          </div>
        ) : null}
      </>
    );
    footer = (
      <button
        className="mk-save"
        data-make="done"
        onClick={() => go("about")}
        type="button"
      >
        Done
      </button>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (readOnly) return;
    if (screen === "about") void create();
    else if (screen === "connect" && !checking) void chooseAgent();
  };

  return (
    <form
      className="mk-form"
      data-finish={drawn?.name ?? finish}
      noValidate
      onSubmit={submit}
    >
      <div className="mk-top">
        {screen !== "about" ? (
          <button
            aria-label="Back"
            className="mk-icon"
            data-make="back"
            onClick={back}
            type="button"
          >
            <IconChevronLeft aria-hidden />
          </button>
        ) : null}
        <Dialog.Title id="mkTitle">
          {screen === "template" && viewing ? viewing.name : TITLES[screen]}
        </Dialog.Title>
        {screen === "about" && !readOnly && !copyFrom ? (
          <button
            className="mk-text mk-templates"
            data-make="templates"
            disabled={busy}
            onClick={() => go("templates")}
            type="button"
          >
            <IconLayoutGrid aria-hidden />
            Templates
          </button>
        ) : null}
        <button
          aria-label="Close"
          className="mk-icon"
          data-make="close"
          onClick={onClose}
          type="button"
        >
          <IconX aria-hidden />
        </button>
      </div>
      <div className="mk-body" ref={body}>
        {content}
      </div>
      {footer && !readOnly ? <div className="mk-foot">{footer}</div> : null}
    </form>
  );
}

/** The first colour none of the person's Bots is drawn in (the finish picker's rule). */
const firstFree = firstFreeFinish;

/** A row on About that opens a sub-screen, with what is chosen there beside it. */
function NavRow({
  id,
  icon,
  label,
  detail,
  onOpen,
}: {
  id: string;
  icon: ReactNode;
  label: string;
  detail: string;
  onOpen: () => void;
}) {
  return (
    <button className="mk-row" data-make={id} onClick={onOpen} type="button">
      {icon}
      <span>{label}</span>
      {detail ? <small>{detail}</small> : null}
      <IconChevronRight aria-hidden />
    </button>
  );
}

/** A framework as the dialog names it: AG-UI for an agent somebody already runs. */
function frameworkName(id: string): string {
  if (id === "byo-url") return "AG-UI";
  return CONNECTION_OPTIONS.find((one) => one.id === id)?.name ?? "AG-UI";
}

/** The first marks drawn on Connect an agent, so the frameworks it takes are seen before it opens. */
const CONNECT_MARKS = MARKED.slice(0, 4);

/**
 * Model's Connect an agent: today's "Bring your own agent" card as one of the dialog's rows. The
 * frameworks it takes are named under it and their marks drawn beside it; once an agent is chosen,
 * its framework is.
 */
function ConnectRow({
  chosen,
  onOpen,
}: {
  chosen: string;
  onOpen: () => void;
}) {
  return (
    <button
      className="mk-row mk-connect"
      data-make="connect"
      onClick={onOpen}
      type="button"
    >
      <IconLink aria-hidden />
      <span>
        <span className="block">Connect an agent</span>
        <span className="mk-connect-detail">{FRAMEWORKS_SENTENCE}</span>
      </span>
      {chosen ? (
        <small>{chosen}</small>
      ) : (
        <span aria-hidden="true" className="mk-marks">
          {CONNECT_MARKS.map((one) => (
            <span key={one.id}>
              <HarnessMark id={one.mark} name={one.name} />
            </span>
          ))}
        </span>
      )}
      <IconChevronRight aria-hidden />
    </button>
  );
}

/**
 * Under the agent's address: what a framework's receiver needs to give the Bot its full role and
 * tool guidance, with the docs that set it up. Nothing for a framework that needs nothing.
 */
function FrameworkDocsHint({ harness }: { harness: string }) {
  const setup = TRUSTED_GUIDANCE_SETUP[harness];
  if (!setup) return null;
  return (
    <small className="mk-hint" data-note="framework-docs">
      {TRUSTED_GUIDANCE_WORDS}{" "}
      {setup.map((entry, index) => (
        <span key={entry.name}>
          {index > 0 ? " or " : null}
          <a href={entry.href} rel="noopener noreferrer" target="_blank">
            {entry.name}
          </a>
        </span>
      ))}
      .
    </small>
  );
}

/**
 * Under the chosen template's chip: what the new Bot still needs from the person and the skills it
 * brings, each by the command it will go under (a slug already taken gives the template's the next
 * free one, and the note names that one). Until the skills are read, the template's own.
 */
function TemplateNote({ template }: { template: BotTemplate }) {
  const known = useQuery(skillListQueryOptions()).data;
  const places = known
    ? placeTemplateSkills(known, template.skills)
    : template.skills.map((skill) => ({
        wanted: skill.slug,
        slug: skill.slug,
        reused: false,
      }));
  return (
    <small
      className="mk-hint mk-template-note"
      data-note="template"
      id="mkTemplateNote"
    >
      {template.needs}
      {places.length > 0 ? (
        <>
          {" "}
          It comes with {places.length === 1 ? "the skill" : "the skills"}{" "}
          {commandList(
            places.map((place) => place.slug),
            ", ",
          )}
          .{movedWords(places)}
        </>
      ) : null}
    </small>
  );
}

/**
 * One template's details in Browse templates: what a Bot made from it does, what it needs, what to
 * ask it and the skills it brings, as today's template page says them. Use template is the footer.
 */
function TemplateDetails({ template }: { template: BotTemplate }) {
  return (
    <div className="mk-detail">
      <div className="mk-detail-head">
        <BotOrb
          finish={template.finish}
          name={template.name}
          seed={`template:${template.id}`}
          size={40}
        />
        <span>
          <b>{template.summary}</b>
          <small>{template.category}</small>
        </span>
      </div>
      <h3>What it does</h3>
      <p>{template.description}</p>
      <h3>What it needs</h3>
      <p>{template.needs}</p>
      <h3>Try asking</h3>
      <ul aria-label="Try asking">
        {template.examples.map((example) => (
          <li key={example}>{example}</li>
        ))}
      </ul>
      <h3>Skills it brings</h3>
      <ul aria-label="Skills it brings">
        {template.skills.map((skill) => (
          <li key={skill.slug}>
            <b>{skill.title}</b>
            <small>/{skill.slug}</small>
            <span>{skill.summary}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One choice on a sub-screen: a radio in its group. Arrows move between choices and choose; a
 * press (pointer, Enter or Space) chooses and goes back to About.
 */
function Choice({
  value,
  title,
  detail,
  leading,
  onPick,
}: {
  value: string;
  title: string;
  detail?: string;
  leading?: ReactNode;
  onPick: () => void;
}) {
  return (
    <Radio.Root
      className="mk-choice"
      data-make={`choice:${value}`}
      onClick={onPick}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onPick();
        }
      }}
      value={value}
    >
      {leading}
      <span>
        <b>{title}</b>
        {detail ? <small>{detail}</small> : null}
      </span>
      <Radio.Indicator className="mk-check">
        <IconCheck aria-hidden />
      </Radio.Indicator>
    </Radio.Root>
  );
}

/** A switch row: the app or the computer, its name and what it means, the switch at the end. */
function Toggle({
  id,
  icon,
  label,
  detail,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  icon: ReactNode;
  label: string;
  detail?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="mk-switch" data-disabled={disabled || undefined}>
      {icon}
      <span>
        <b id={`${id}-label`}>{label}</b>
        {detail ? <small id={`${id}-detail`}>{detail}</small> : null}
      </span>
      <Switch
        aria-describedby={detail ? `${id}-detail` : undefined}
        aria-labelledby={`${id}-label`}
        checked={checked}
        className="mk-switch-control"
        disabled={disabled}
        id={id}
        onCheckedChange={onChange}
      />
    </div>
  );
}

/* ---------- Birth ---------- */

/**
 * The new Bot's orb travels from the dialog to its first view (a view transition named
 * `chosen-orb`, bot-maker.css), the rest of the view fading in after it. Where view transitions
 * aren't there, the change is made and the first view's orb rises the last 8px (`data-birth=arrive`).
 * The change itself is never held up by the motion: a first view not drawn within the transition's
 * short wait isn't animated to (`changeView`, lib/view-transition.ts).
 */
function birth(commit: () => void) {
  const root = document.documentElement;
  if (motionQuiet()) {
    commit();
    return;
  }
  const arrive = () => {
    root.dataset.birth = "arrive";
    window.setTimeout(() => {
      if (root.dataset.birth === "arrive") delete root.dataset.birth;
    }, ARRIVE_WITHIN_MS);
  };
  if (!viewTransitions()) {
    arrive();
    commit();
    return;
  }
  root.dataset.birth = "from";
  // Through the one wrapper (lib/view-transition.ts): its wait for the first view is a
  // MutationObserver and a 200 ms timer, never animation frames, which don't run while the update
  // holds the page (a wait in frames timed the transition out and left the new chat grey).
  changeView({
    commit: () => {
      commit();
      root.dataset.birth = "to";
    },
    drawn: () => document.querySelector(".first-greeting") !== null,
    // Its first view isn't there yet (its chat still opening): no orb to carry, so none is; its
    // orb rises when the view comes, as where view transitions aren't there.
    notDrawn: arrive,
    ended: () => {
      if (root.dataset.birth !== "arrive") delete root.dataset.birth;
    },
  });
}

/** How long a first view that arrives after the change has to rise, as where view transitions aren't. */
const ARRIVE_WITHIN_MS = 600;

/** The composer of the Bot's first view takes focus once it is there. */
function focusComposer() {
  let frames = 0;
  const look = () => {
    const box = document.querySelector<HTMLElement>(
      '[data-slot="composer-input"] [role="textbox"]',
    );
    if (box) return box.focus({ preventScroll: true });
    frames += 1;
    if (frames < 60) window.requestAnimationFrame(look);
  };
  window.requestAnimationFrame(look);
}
