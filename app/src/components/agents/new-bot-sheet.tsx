import { ReadOnlyNotice } from "@/components/licence/read-only";
import { useReadOnly } from "@/lib/licence/read-only";
import type {
  BotTemplate,
  BotTemplateSkill,
} from "@openbot/shared/bot-templates";
import {
  DEFAULT_BOT_ENGINE,
  OPENBOT_HARNESS_NAME,
  reachedThroughMastra,
  summaryFor,
  WEB_HARNESSES,
} from "@openbot/shared/harnesses";
import {
  type UseQueryResult,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MotionConfig, motion, useReducedMotion } from "motion/react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { CustomAgentCta } from "@/components/agents/custom-agent-cta";
import { HarnessMark } from "@/components/agents/harness-mark";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { BusinessComputerLink } from "@/components/edition/team-features-dialog";
import {
  IconCheck,
  IconInfoCircle,
  IconLayoutGrid,
  IconLock,
  IconPlugConnected,
  IconUsers,
} from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { RoutinesAppHint } from "@/components/routines/routines-app-hint";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  type AgentFormValues,
  agentFormSchema,
  agentInputFrom,
} from "@/lib/agents/form";
import {
  ISOLATION_NOT_ALLOWED,
  isolatedExplained,
  isolationUnavailable,
} from "@/lib/agents/isolation";
import { createAgentMutationOptions } from "@/lib/agents/mutations";
import { publicVisibilityWords } from "@/lib/agents/public-words";
import { testAgentConnection } from "@/lib/agents/queries";
import { CreateBotRequestHarness } from "@/lib/api/generated/model";
import { idempotencyKey } from "@/lib/api/request";
import { sendRetrying } from "@/lib/api/retrying";
import { giveBotApp, takeBackBotAppFor } from "@/lib/app-access/mutations";
import {
  type GiveableApp,
  giveableAppsQueryOptions,
} from "@/lib/app-access/queries";
import { appsQueryOptions } from "@/lib/apps/queries";
import { templateIcon } from "@/lib/bot-templates/library";
import { isComposing } from "@/lib/composing";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { canChoose } from "@/lib/models/connections";
import { botDefaultFor, type ModelPick, shownPick } from "@/lib/models/effort";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { EASE_OUT } from "@/lib/motion";
import { useOrganizationAudience } from "@/lib/organizations/queries";
import { type PluginServer, pluginKeys } from "@/lib/plugins/queries";
import {
  offerTemplateSkills,
  placeTemplateSkills,
  type TemplateSkillPlace,
} from "@/lib/skills/mutations";
import { skillListQueryOptions } from "@/lib/skills/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Where a new Bot is made: a wide sheet floating in from the right, so the roster it is being added
 * to stays in view behind it.
 *
 * New Bot details open first. Cancel, Escape and a click outside close the sheet.
 *
 * It starts blank, with one quiet way to the template library (Browse templates). Given a template,
 * which the library's Use template does, it opens filled in from it: the name, the instructions and
 * the skills it brings, all the person's to change before Create.
 */
export function NewBotSheet({
  open,
  onClose,
  onCreated,
  template,
  agentAddress,
}: {
  open: boolean;
  onClose: () => void;
  /** The new Bot's id, so the caller can take the person to it. */
  onCreated: (agentId: string) => void;
  /** The template to fill the form in from (`shared/bot-templates.ts`). */
  template?: BotTemplate;
  /**
   * The address of an agent to connect, from a link (`linkedAgentAddress`): the sheet opens to
   * connect it, and the address step starts with it filled in. Nothing is sent until the person
   * presses Create Bot.
   */
  agentAddress?: string;
}) {
  return (
    <Sheet
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <SheetContent
        className="gap-0 data-[side=right]:w-[calc(100%-1rem)] data-[side=right]:sm:max-w-2xl"
        showCloseButton={false}
        side="right"
        variant="inset"
      >
        {/* Inside the popup, so it unmounts on close and a reopened sheet starts empty. */}
        {useReadOnly() ? (
          <NewBotOff />
        ) : (
          <NewBotFlow
            onCreated={onCreated}
            startAddress={agentAddress}
            startFrom={template}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

/** While OpenBot is read-only for want of a payment: why no Bot can be made or connected now. */
function NewBotOff() {
  return (
    <>
      <SheetHeader className="p-6">
        <SheetTitle className="text-2xl font-semibold tracking-tight">
          New Bot
        </SheetTitle>
      </SheetHeader>
      <div className="flex-1 px-6">
        <ReadOnlyNotice what="You can't make or connect a Bot right now." />
      </div>
      <SheetFooter className="flex-row border-t border-border">
        <SheetClose render={<Button variant="outline">Close</Button>} />
      </SheetFooter>
    </>
  );
}

/**
 * Details come first; custom agents then choose a framework and verify their endpoint.
 * Advancing from the endpoint also tests it, so there is no separate Test action to forget.
 */
const STEPS = ["about", "runtime", "endpoint"] as const;
const CONNECTION_OPTIONS = [
  ...WEB_HARNESSES.filter((harness) => harness.id === "byo-url"),
  ...WEB_HARNESSES.filter((harness) => harness.id !== "byo-url"),
];
type Step = (typeof STEPS)[number];

/**
 * Where the Bot runs: on this deployment, or behind a framework somebody hosts.
 *
 * The framework is kept for its connection instructions and default role description, and sent with
 * the create. Every framework but Mastra is reached the same way, at an AG-UI address. A Mastra
 * server is reached through Mastra's own API, which the server picks from the framework sent.
 */
export type Runtime =
  | { kind: "builtin" }
  | { kind: "managed"; harness: string };

/**
 * The framework as the API names it, or undefined for "An agent you already run" (`byo-url`), which
 * names none. The API lists the same ids as the harness catalogue, and api/openapi-harnesses.test.ts
 * fails if the two drift apart.
 */
export function declaredFramework(
  id: string,
): CreateBotRequestHarness | undefined {
  const known: readonly string[] = Object.values(CreateBotRequestHarness);
  return id !== "" && known.includes(id)
    ? (id as CreateBotRequestHarness)
    : undefined;
}

/** Framework name used in default custom-agent instructions. */
function frameworkName(runtime: Runtime): string {
  if (runtime.kind === "builtin") return "Assistant";
  if (runtime.harness === "byo-url") return "AG-UI agent";
  const harness = WEB_HARNESSES.find(
    (harness) => harness.id === runtime.harness,
  );
  return harness ? harness.name : "AG-UI agent";
}

/**
 * The subtitle under a new Bot's name: what runs it. OpenBot itself for a Bot that runs here, the
 * framework for one picked from the list. Nothing for an agent somebody already runs, since OpenBot
 * cannot know what is behind its address.
 */
function poweredBy(runtime: Runtime): string {
  if (runtime.kind === "builtin") return `Powered by ${OPENBOT_HARNESS_NAME}`;
  if (runtime.harness === "byo-url") return "";
  const framework = WEB_HARNESSES.find(
    (harness) => harness.id === runtime.harness,
  );
  return framework ? `Powered by ${framework.name}` : "";
}

/**
 * The role description sent when the person wrote no custom instructions.
 *
 * The server requires one, and for a Bot that runs here it is more than a description: it is the
 * system prompt the Bot runs on. So that one gets a sentence it can actually act on. A Bot somebody
 * else runs takes its instructions from wherever it runs, and gets a plain line saying where.
 */
function defaultInstructions(name: string, runtime: Runtime): string {
  if (runtime.kind === "builtin") {
    return `You are ${name}. Help the people you work with on whatever they bring you, clearly and briefly.`;
  }
  return `Connected from ${frameworkName(runtime)}.`;
}

/**
 * The steps and everything answered in them, held above all three so going Back loses nothing.
 *
 * Every way forward — Continue, Create, or Enter in a field — is the form's submit. Create on the
 * last step makes the Bot. Back never validates; a half answer is fine to leave and come back to.
 *
 * The body is the one part of the sheet that scrolls. The title, and the heading of the step that has
 * one, sit above it in `SheetHeader` and stay put while a long list scrolls under them. FOUND IN
 * DOGFOODING (15 Dec 2026): the whole sheet once scrolled as one, and the list of agent frameworks
 * took both headings off the top with it.
 */
function NewBotFlow({
  onCreated,
  startFrom,
  startAddress,
}: {
  onCreated: (agentId: string) => void;
  startFrom?: BotTemplate;
  /** An agent's address from a link: the flow connects that agent, and its address step starts filled in. */
  startAddress?: string;
}) {
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const personal = capabilities?.edition === "personal";
  const createAgent = useMutation(createAgentMutationOptions(queryClient));
  /*
   * Assumed available while the answer loads, so the common deployment never sees the option flash
   * from disabled to enabled; the server refuses the create either way.
   */
  const builtInAvailable = capabilities?.builtInBots ?? true;
  /*
   * A computer of its own: whether this deployment can make one, and whether an administrator lets
   * this person ask. Unavailable until the deployment says otherwise, since promising a computer
   * that cannot be made is the worse mistake; allowed unless the switch says no, since the server
   * refuses a create without it either way.
   */
  const isolationAvailable = capabilities?.isolatedBots ?? false;
  const { data: mine } = useQuery(myCapabilitiesQueryOptions());
  const isolationAllowed = mine?.capabilities.isolatedComputers !== false;
  /** Shared with the person's own computer unless they tick it. */
  const [isolated, setIsolated] = useState(false);
  /*
   * The Bot's default model, for a Bot that runs here: none until the person picks one, so a Bot
   * made without touching it is made as before, on the deployment's default.
   */
  const { data: catalogue } = useQuery(modelCatalogueQueryOptions());
  const [defaultPick, setDefaultPick] = useState<ModelPick>();
  const [step, setStep] = useState<Step>("about");
  const [direction, setDirection] = useState(1);
  /** Whether the body has scrolled under the header, which then shows the line between them. */
  const [scrolled, setScrolled] = useState(false);
  const [name, setName] = useState(startFrom?.name ?? "");
  const [nameError, setNameError] = useState<string>();
  const [instructions, setInstructions] = useState(
    startFrom?.instructions ?? "",
  );
  /** Private until said otherwise: a Bot shown to everybody by accident is the worse mistake. */
  const [visibility, setVisibility] = useState<Visibility>("private");
  /** Run it here unless the person picks otherwise: the answer that needs nothing set up. */
  const [runtime, setRuntime] = useState<Runtime | null>({ kind: "builtin" });
  /*
   * Opened from a link with an agent's address, the sheet is for connecting that agent: Continue on
   * the first step goes on to the framework, never to making a Bot that runs here, which would leave
   * the address behind.
   */
  const connecting = startAddress !== undefined;
  const custom = !builtInAvailable || connecting;
  const [endpoint, setEndpoint] = useState(startAddress ?? "");
  const [key, setKey] = useState("");
  /** Whether Continue was pressed on the address, which is when its error becomes worth showing. */
  const [tried, setTried] = useState(false);
  /** Continue on the address is dialling it, before anything is created. */
  const [checking, setChecking] = useState(false);
  /**
   * Why the server could not reach the address on the last Continue, in its own words. The refusal
   * itself, not its words: a hold is drawn calmly (lib/load-failure.tsx).
   */
  const [unreachable, setUnreachable] = useState<Failure>();
  /** The Bot just made, held for the moment the sheet spends saying so before it hands over. */
  const [createdId, setCreatedId] = useState<string>();
  /**
   * The person's own apps this Bot may use. Ticked unless the person unticks one: an app they
   * connected is one they already use, and a new Bot that cannot reach any of it is no use until
   * somebody finds the Bot page. Kept as what was UNticked so an app that loads late arrives ticked.
   */
  const giveable = useQuery(giveableAppsQueryOptions()).data ?? [];
  /*
   * In the personal edition there is nothing to pick: every Bot gets every tool of every app that is
   * turned on, at its first run (`withPersonalDefaults` in the server),
   * and one Bot can't be left out of one. So the sheet lists every app that is turned on, the same
   * list Connections shows as on, and not only the ones this person could give.
   */
  const turnedOn = useQuery({
    ...appsQueryOptions(),
    enabled: personal,
  });
  const [leftOut, setLeftOut] = useState<Set<string>>(() => new Set());
  /** The template the form was filled from, if any (`shared/bot-templates.ts`). */
  const [template, setTemplate] = useState<BotTemplate | undefined>(startFrom);
  const reduceMotion = useReducedMotion();

  /*
   * A template fills in what the person hasn't written, and takes back only what it wrote: a name or
   * instructions the person typed or changed stay as they are. Remove on the template's note takes
   * it back this way.
   */
  const chooseTemplate = (next: BotTemplate | undefined) => {
    const written = (value: string, from: string | undefined) =>
      value.trim() === "" || value === from;
    if (written(name, template?.name)) {
      setName(next?.name ?? "");
      setNameError(undefined);
    }
    if (written(instructions, template?.instructions))
      setInstructions(next?.instructions ?? "");
    setTemplate(next);
  };

  // A deployment with no Bot of its own cannot run one here, so nothing is chosen for the person.
  useEffect(() => {
    if (!builtInAvailable) {
      setRuntime((current) => (current?.kind === "builtin" ? null : current));
    }
  }, [builtInAvailable]);

  /*
   * Read through a ref so the timer below is not restarted by a caller that passes a fresh arrow on
   * every render; the hand-over should happen once, a fixed beat after the Bot exists.
   */
  const onCreatedRef = useRef(onCreated);
  useEffect(() => {
    onCreatedRef.current = onCreated;
  });
  /*
   * The ticked apps being given, which start once the Bot exists and run while the created view
   * shows. The hand-over waits for them too, so the Bot's page opens with its apps on it.
   */
  const giving = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * The template's skills as they went on the new Bot, said on the created view: a slug that was
   * taken puts one under another slug than the note named, and the view says which.
   */
  const [offered, setOffered] = useState<TemplateSkillPlace[]>();
  /** Whether the created view has something to say about the skills, once they are offered. */
  const sayingOfSkills = useRef<Promise<boolean>>(Promise.resolve(false));
  useEffect(() => {
    if (!createdId) return;
    let cancelled = false;
    const beatMs = reduceMotion ? CREATED_BEAT_REDUCED_MS : CREATED_BEAT_MS;
    const wait = () =>
      new Promise((resolve) => window.setTimeout(resolve, beatMs));
    void Promise.all([wait(), giving.current, sayingOfSkills.current]).then(
      async ([, , saying]) => {
        // Held a beat longer when it says a skill moved or was left off, so it can be read.
        if (saying && !cancelled) await wait();
        if (!cancelled) onCreatedRef.current(createdId);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [createdId, reduceMotion]);

  const named = name.trim() !== "";
  const endpointIssue =
    endpoint.trim() === ""
      ? "Enter your agent's address."
      : agentFormSchema.shape.endpoint.safeParse(endpoint).error?.issues[0]
          ?.message;
  const busy = checking || createAgent.isPending;
  /*
   * Never a dead button while an answer is missing: Create and Continue stay pressable, and a press
   * with the name or the address missing says so under that field and takes the person there
   * (`showField`). Only a press already under way holds them.
   */
  const canContinue =
    !busy && (step !== "runtime" || runtime?.kind === "managed");

  /*
   * The field whose error a press has just shown, counted so a second press with the same error
   * still takes the person back to it.
   */
  const [shown, setShown] = useState<{ id: string; press: number }>();
  const showField = (id: string) =>
    setShown((last) => ({ id, press: (last?.press ?? 0) + 1 }));
  useEffect(() => {
    if (!shown) return;
    const input = document.getElementById(shown.id);
    /*
     * The whole field, its label and its error with it, scrolled into the sheet's view, then the
     * input focused without a second scroll. Focus alone was not enough: in Safari and OpenBot
     * Desktop's window a pressed button doesn't take focus, so the name the sheet opened on was
     * still focused, focusing it again scrolled nothing, and the error stayed out of sight.
     */
    (input?.closest('[data-slot="field"]') ?? input)?.scrollIntoView({
      block: "nearest",
      behavior: reduceMotion ? "auto" : "smooth",
    });
    input?.focus({ preventScroll: true });
  }, [shown, reduceMotion]);

  /** Whether the name is there, and if not, the press says so at the name. */
  const nameGiven = () => {
    const parsed = agentFormSchema.shape.name.safeParse(name);
    if (parsed.success) {
      setNameError(undefined);
      return true;
    }
    setNameError(parsed.error.issues[0]?.message);
    showField("new-bot-name");
    return false;
  };

  const go = (to: Step) => {
    setDirection(STEPS.indexOf(to) > STEPS.indexOf(step) ? 1 : -1);
    setTried(false);
    setUnreachable(undefined);
    createAgent.reset();
    // The new step's body starts at its top (it is keyed by step), so nothing is under the header.
    setScrolled(false);
    setStep(to);
  };

  const create = async (chosen: Runtime) => {
    const managed = chosen.kind === "managed";
    /*
     * A Bot somebody runs names its framework; one that runs here names the engine new Bots run
     * on (`DEFAULT_BOT_ENGINE`). The server decides each run's engine from there.
     */
    const framework = declaredFramework(
      managed ? chosen.harness : DEFAULT_BOT_ENGINE,
    );
    const agent = await createAgent.mutateAsync({
      ...agentInputFrom({
        name: name.trim(),
        title: poweredBy(chosen),
        roleDescription:
          instructions.trim() || defaultInstructions(name.trim(), chosen),
        visibility: personal ? "private" : visibility,
        // A Bot that runs here has no address; whatever was typed on the way past stays behind.
        endpoint: managed ? endpoint.trim() : "",
        authValue: managed ? key : "",
        // Only what the box shows: a tick the person can no longer change is not sent.
        isolated:
          !personal && isolated && isolationAvailable && isolationAllowed,
      }),
      // The framework picked from the list, so the Bot is told what runs it, or the engine a Bot
      // that runs here is made on. None for an agent somebody already runs, since nobody said what
      // is behind its address.
      ...(framework ? { harness: framework } : {}),
      // Only a Bot that runs here takes OpenBot's model; an agent somebody runs picks its own.
      ...(!managed && defaultPick
        ? { defaultModel: botDefaultFor(defaultPick, catalogue) }
        : {}),
    });
    /*
     * The apps as the person left them, once the Bot exists, while the created view says it is
     * ready: the Bot is made, and that is what the view says. A refusal is not a failed create: its
     * page lists every app it could be given with a switch each. So each is tried, none holds up the
     * others, and none stops the hand-over.
     *
     * AN UNTICKED APP IS A NO, AND IS SENT AS ONE. Where an organization's apps are open, OpenBot
     * gives a person's own Bot every app they connected the first time its apps are read, unless the
     * person decided that app on that Bot. A tick sent nothing before, so the server had nothing to
     * keep and gave back every app the person unticked (Alex, 13 Dec 2026: a private Bot made with
     * every app unticked opened with all twelve on). So each unticked app is taken back on the new
     * Bot, which the server keeps as the person's decision, across runs and restarts, as the switch
     * on the Bot's page does. Each is tried again while its failure may pass, so one dropped request
     * doesn't leave an app on that the person said no to.
     */
    const brought = template?.skills ?? [];
    // The template's skills, offered on the new Bot as a person would on its Skills page.
    const offering = offerTemplateSkills(queryClient, agent.id, brought)
      // The list of skills not read: none went on, and the created view says so.
      .catch((): TemplateSkillPlace[] => [])
      .then((places) => {
        setOffered(places);
        return places;
      });
    sayingOfSkills.current = offering.then((places) =>
      skillsToTell(brought.length, places),
    );
    giving.current = Promise.allSettled([
      ...giveable.map((app) => {
        const variables = {
          agentId: agent.id,
          app: app.key,
          key: idempotencyKey(),
        };
        return sendRetrying<unknown>(
          () =>
            leftOut.has(app.key)
              ? takeBackBotAppFor(variables)
              : giveBotApp(variables),
          { tries: APP_CHOICE_TRIES },
        );
      }),
      offering,
    ]).then(() => queryClient.invalidateQueries({ queryKey: pluginKeys.all }));
    setCreatedId(agent.id);
  };

  const advance = () => {
    if (step === "runtime" && runtime) {
      return go("endpoint");
    }
    if (step === "endpoint") return connect();
    if (step === "about") {
      if (!nameGiven()) return;
      return custom ? go("runtime") : create({ kind: "builtin" });
    }
  };

  /** Into the custom-agent steps, once the Bot has a name. */
  const toCustom = () => {
    if (nameGiven()) go("runtime");
  };

  /** Back returns to the previous screen without resetting any answers. */
  const previous = (): Step => (step === "endpoint" ? "runtime" : "about");

  /** Verify the endpoint before creating a custom Bot. */
  const connect = async () => {
    // Focus would otherwise fall to the page while the button below is busy.
    const focusAddress = () => showField("new-bot-endpoint");
    if (endpointIssue) {
      setTried(true);
      focusAddress();
      return;
    }
    setUnreachable(undefined);
    /*
     * A Mastra server has no AG-UI route, so the AG-UI test could only fail against it. The create
     * names the framework and the server proves the address against Mastra's own API before it saves
     * anything. What it refused with is shown under the address, as a failed test is.
     */
    if (runtime?.kind === "managed" && reachedThroughMastra(runtime.harness)) {
      try {
        await create(runtime);
      } catch (error) {
        createAgent.reset();
        setUnreachable(failureOf(error, MASTRA_UNREACHABLE));
        focusAddress();
      }
      return;
    }
    setChecking(true);
    const verdict = await testAgentConnection(endpoint.trim(), key).finally(
      () => setChecking(false),
    );
    if (!verdict.ok) {
      setUnreachable(verdict.reason);
      focusAddress();
      return;
    }
    if (runtime?.kind === "managed") await create(runtime);
  };

  if (createdId) {
    return (
      <MotionConfig reducedMotion="user">
        <SheetTitle className="sr-only">New Bot</SheetTitle>
        <CreatedView
          brought={template?.skills ?? []}
          name={name.trim()}
          offered={offered}
        />
      </MotionConfig>
    );
  }

  const submit = () => {
    if (!canContinue) return;
    // The failure is shown from the mutation's own state; nothing more to do with it here.
    void Promise.resolve(advance()).catch(() => undefined);
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      /*
       * Enter in a text field means Continue, handled here rather than left to the browser's
       * implicit submit, because the browser does not ask whether the Enter was a real one. The
       * Enter that confirms a character an input method is composing — Japanese, Chinese, Korean —
       * finishes a character, not the step; WebKit sends it as a submit-worthy Enter regardless.
       * A textarea keeps Enter for its line breaks, and the option buttons keep it for pressing.
       */
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          event.shiftKey ||
          !(event.target instanceof HTMLInputElement)
        ) {
          return;
        }
        event.preventDefault();
        if (!isComposing(event)) submit();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <MotionConfig reducedMotion="user">
        {/*
         * The title, and the step's own heading, stay put while the step scrolls under them. The line
         * under them shows only once something has scrolled beneath it, as on the footer's side.
         */}
        <SheetHeader
          className={cn(
            "gap-6 border-b px-6 pt-8 pb-4 transition-colors",
            scrolled ? "border-border" : "border-transparent",
          )}
        >
          {/* Shares its layout id with the orb on the created view, so it travels there. */}
          <div className="flex items-center gap-3">
            <motion.div className="w-fit" layoutId={ORB_LAYOUT_ID}>
              <OpenBotOrb
                size="40px"
                state={busy ? "thinking" : named ? "listening" : "idle"}
              />
            </motion.div>
            <SheetTitle className="text-2xl font-semibold tracking-tight">
              New Bot
            </SheetTitle>
            {/*
             * The one way from a blank form to the template library, quiet beside the title: the
             * library lives on the Bots page's Templates tab, where every template has room to say
             * what it does. Only on the first step, where a template would fill something in.
             */}
            {step === "about" ? (
              <Button
                className="ml-auto"
                disabled={busy}
                render={<Link search={{}} to="/bots/templates" />}
                size="sm"
                variant="ghost"
              >
                <IconLayoutGrid />
                Browse templates
              </Button>
            ) : null}
          </div>

          {step === "about" ? null : (
            <motion.div
              animate={{ opacity: 1, x: 0 }}
              initial={{ opacity: 0, x: 24 * direction }}
              key={step}
              transition={{ duration: 0.2, ease: EASE_OUT }}
            >
              {step === "runtime" ? (
                <RuntimeHeading />
              ) : (
                <EndpointHeading
                  harness={runtime?.kind === "managed" ? runtime.harness : null}
                />
              )}
            </motion.div>
          )}
        </SheetHeader>

        {/*
         * The one part that scrolls, between the header and the footer, as shadcn's scrollable
         * dialog lays it out. Keyed by step, so each step opens at its top, not where the last one
         * was scrolled to. Without its own overflow it would shrink and paint over the footer.
         */}
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden px-6 pb-6",
            step === "runtime" ? "pt-0" : "pt-2",
          )}
          key={step}
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
        >
          <motion.div
            animate={{ opacity: 1, x: 0 }}
            initial={{ opacity: 0, x: 24 * direction }}
            transition={{ duration: 0.2, ease: EASE_OUT }}
          >
            {step === "about" ? (
              <>
                <AboutStep
                  templateNote={
                    template ? (
                      <TemplateNote
                        disabled={busy}
                        onRemove={() => chooseTemplate(undefined)}
                        template={template}
                      />
                    ) : startAddress !== undefined ? (
                      <AgentAddressNote address={startAddress} />
                    ) : null
                  }
                  personal={personal}
                  apps={giveable}
                  turnedOn={turnedOn}
                  instructions={instructions}
                  leftOut={leftOut}
                  name={name}
                  nameError={nameError}
                  onApp={(app, used) =>
                    setLeftOut((current) => {
                      const next = new Set(current);
                      if (used) next.delete(app);
                      else next.add(app);
                      return next;
                    })
                  }
                  isolation={{
                    checked: isolated,
                    available: isolationAvailable,
                    allowed: isolationAllowed,
                    cloud: capabilities?.hostedSignIn === true,
                    onChange: setIsolated,
                  }}
                  onInstructions={setInstructions}
                  onName={(value) => {
                    setName(value);
                    setNameError(undefined);
                  }}
                  onVisibility={setVisibility}
                  visibility={visibility}
                  modelField={
                    // An agent somebody runs picks its own model, so a sheet for one asks for none.
                    builtInAvailable && !connecting && canChoose(catalogue) ? (
                      <Field>
                        <FieldLabel>
                          Default model
                          <span className="font-normal text-muted-foreground">
                            Optional
                          </span>
                        </FieldLabel>
                        <ModelPicker
                          catalogue={catalogue}
                          // Leaving for Settings would lose everything typed here.
                          connectMore={false}
                          // A Bot's default: Auto would save a fixed model, not follow one.
                          offerAuto={false}
                          onChange={setDefaultPick}
                          showValue
                          value={defaultPick ?? shownPick(null, catalogue)}
                        />
                        <FieldDescription>
                          New conversations with this Bot start on this model.
                          You can change it later in its Setup.
                        </FieldDescription>
                      </Field>
                    ) : null
                  }
                />
                {!builtInAvailable && (
                  <p className="mt-3 text-sm text-muted-foreground">
                    An admin must enable built-in hosting before you can run a
                    Bot here.
                  </p>
                )}
              </>
            ) : step === "runtime" ? (
              <RuntimeStep
                onChoose={(chosen) => {
                  setRuntime(chosen);
                  go("endpoint");
                }}
              />
            ) : (
              <EndpointStep
                endpoint={endpoint}
                endpointError={
                  tried
                    ? endpointIssue === undefined
                      ? undefined
                      : { message: endpointIssue }
                    : unreachable
                }
                harness={runtime?.kind === "managed" ? runtime.harness : null}
                onEndpoint={(value) => {
                  setEndpoint(value);
                  setTried(false);
                  setUnreachable(undefined);
                }}
                onKey={(value) => {
                  setKey(value);
                  setUnreachable(undefined);
                }}
                secret={key}
              />
            )}
          </motion.div>

          {step === "about" && builtInAvailable ? (
            <div className="mt-auto pt-10">
              <CustomAgentCta disabled={busy} onConnect={toCustom} />
            </div>
          ) : null}

          {createAgent.error ? (
            <p className="mt-6 text-destructive text-sm" role="alert">
              {failureSaid(createAgent.error)}
            </p>
          ) : null}
        </div>
      </MotionConfig>

      <SheetFooter className="flex-row flex-wrap items-center justify-between border-t border-border">
        {step === "about" ? (
          <SheetClose
            render={<Button className="px-4" size="lg" variant="ghost" />}
          >
            Cancel
          </SheetClose>
        ) : (
          <Button
            className="px-4"
            disabled={busy}
            onClick={() => go(previous())}
            size="lg"
            type="button"
            variant="ghost"
          >
            Back
          </Button>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {step !== "runtime" && (
            <Button
              className="px-4"
              disabled={!canContinue}
              size="lg"
              type="submit"
            >
              {checking
                ? "Checking…"
                : createAgent.isPending
                  ? "Creating…"
                  : step === "endpoint" || (step === "about" && !custom)
                    ? "Create Bot"
                    : "Continue"}
            </Button>
          )}
        </div>
      </SheetFooter>
    </form>
  );
}

/** Said when a Mastra create failed without a sentence of the server's own. */
export const MASTRA_UNREACHABLE =
  "Couldn't reach a Mastra server at that address.";

/** How long the created view holds before handing over to the new Bot's page. */
const CREATED_BEAT_MS = 1600;
/** Shorter with reduced motion: nothing is moving, so the pause is only long enough to read. */
const CREATED_BEAT_REDUCED_MS = 900;
/**
 * Tries for each app's give or no once the Bot exists, with backoff between (`sendRetrying`): enough
 * for a dropped request or a busy moment to pass, few enough that the hand-over, which waits for
 * them, is never held for long.
 */
const APP_CHOICE_TRIES = 3;
const ORB_LAYOUT_ID = "new-bot-orb";

/**
 * The beat between the Bot existing and the person arriving at it.
 *
 * Without it the sheet vanished mid-press and a different page appeared, which read as the form
 * being lost rather than finished. The orb that has sat in the corner of every step travels to the
 * middle, grows, settles into its finished state with a check beside it, and the Bot is named as
 * ready. Then the caller closes the sheet and takes the person there.
 *
 * It is a status, announced once, with nothing to press: closing the sheet now leaves the Bot made
 * and on the roster, which is the same place the hand-over would have led.
 */
function CreatedView({
  name,
  brought,
  offered,
}: {
  name: string;
  /** The skills of the template it was made from; none without one. */
  brought: readonly BotTemplateSkill[];
  /** Where each went on the Bot, once they have; undefined while they go on. */
  offered: readonly TemplateSkillPlace[] | undefined;
}) {
  const said = offered ? createdSkillWords(brought, offered) : null;
  return (
    <div
      aria-live="polite"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-6 text-center"
      role="status"
    >
      <div className="relative">
        <motion.div
          layoutId={ORB_LAYOUT_ID}
          transition={{ type: "spring", bounce: 0.25, duration: 0.7 }}
        >
          <OpenBotOrb size="88px" state="done" />
        </motion.div>
        <motion.span
          animate={{ opacity: 1, scale: 1 }}
          className="absolute -right-0.5 -bottom-0.5 flex size-7 items-center justify-center rounded-full bg-success text-background ring-3 ring-popover"
          // From 0.6, not 0: nothing real appears from nothing. The bounce is this moment's delight,
          // kept to 0.3 so it settles rather than wobbles.
          initial={{ opacity: 0, scale: 0.6 }}
          transition={{
            delay: 0.45,
            type: "spring",
            bounce: 0.3,
            duration: 0.5,
          }}
        >
          <IconCheck aria-hidden className="size-4" stroke={3} />
        </motion.span>
      </div>
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        initial={{ opacity: 0, y: 8 }}
        transition={{ delay: 0.3, duration: 0.35, ease: EASE_OUT }}
      >
        <h2 className="break-words font-semibold text-xl tracking-tight">
          {name} is ready
        </h2>
        {said ? (
          <p
            className="mt-1 text-pretty text-muted-foreground text-sm"
            data-testid="new-bot-created-skills"
          >
            {said}
          </p>
        ) : null}
        <p className="mt-1 text-muted-foreground text-sm">Taking you to it…</p>
      </motion.div>
    </div>
  );
}

/** A template skill that went on under another slug than the template's own. */
function moved(place: TemplateSkillPlace): boolean {
  return place.slug !== place.wanted;
}

/**
 * A skill's command as a person types it, on one line: a narrow column broke `/whats-changed` at
 * its hyphen, and half a command reads as two words.
 */
function Command({ slug }: { slug: string }) {
  return <span className="whitespace-nowrap">/{slug}</span>;
}

/** `/a`, `/a, /b` or, with `and`, `/a and /b`, `/a, /b and /c`. */
function commandList(slugs: readonly string[], last: ", " | " and ") {
  return slugs.map((slug, index) => (
    <Fragment key={slug}>
      {index === 0 ? null : index === slugs.length - 1 ? last : ", "}
      <Command slug={slug} />
    </Fragment>
  ));
}

/** What the skills that took another slug are called on this Bot, one sentence each. */
function movedWords(places: readonly TemplateSkillPlace[]) {
  return places.filter(moved).map((place) => (
    <Fragment key={place.wanted}>
      {" "}
      <Command slug={place.wanted} /> is taken, so this Bot's is{" "}
      <Command slug={place.slug} />.
    </Fragment>
  ));
}

/**
 * What the template's skills are on the Bot just made: the slugs they went under, any that took
 * another slug because theirs was taken, and any that couldn't be put on. Null when there is
 * nothing to say beyond what the note said before Create.
 */
function createdSkillWords(
  brought: readonly BotTemplateSkill[],
  offered: readonly TemplateSkillPlace[],
): ReactNode {
  if (!skillsToTell(brought.length, offered)) return null;
  const missing = brought
    .map((skill) => skill.slug)
    .filter((slug) => !offered.some((place) => place.wanted === slug));
  return (
    <>
      {offered.length > 0 ? (
        <>
          It has{" "}
          {commandList(
            offered.map((place) => place.slug),
            " and ",
          )}
          .{movedWords(offered)}
        </>
      ) : null}
      {missing.length > 0 ? (
        <>
          {offered.length > 0 ? " " : null}Couldn't add{" "}
          {commandList(missing, " and ")}.
        </>
      ) : null}
    </>
  );
}

/**
 * Whether the created view has something to say about the skills: one went under another slug than
 * the template's, which is said again once it has, or one couldn't be put on.
 */
function skillsToTell(
  brought: number,
  offered: readonly TemplateSkillPlace[],
): boolean {
  return offered.length < brought || offered.some(moved);
}

type Visibility = AgentFormValues["visibility"];

/** The two ways a Bot can be seen, in the words the old wizard used for them. */
const VISIBILITY_OPTIONS: Array<{
  value: Visibility;
  title: string;
  description?: string;
  icon: typeof IconLock;
}> = [
  {
    value: "private",
    title: "Private",
    description: "Only you can see it and talk to it.",
    icon: IconLock,
  },
  {
    value: "public",
    title: "Public",
    // No sentence of its own: said for the organization the person is in (`publicVisibilityWords`).
    icon: IconUsers,
  },
];

/**
 * Shared details for both hosting paths. Name is required; instructions are optional.
 * Visibility sits alongside the name because it does not need a separate screen.
 * Connected apps are selected initially and only shown when some can be granted.
 * In the personal edition the apps are listed, not picked: see {@link EveryAppList}.
 * These choices stay in the parent flow while navigating between screens.
 */
function AboutStep({
  personal,
  apps,
  turnedOn,
  leftOut,
  onApp,
  isolation,
  name,
  nameError,
  instructions,
  visibility,
  onName,
  onInstructions,
  onVisibility,
  modelField,
  templateNote,
}: {
  /** The Default model field, for a Bot that runs here and has models to choose from. */
  modelField?: ReactNode;
  /** The template the form was filled in from, above the name. */
  templateNote?: ReactNode;
  name: string;
  nameError?: string;
  instructions: string;
  visibility: Visibility;
  onName: (value: string) => void;
  onInstructions: (value: string) => void;
  onVisibility: (value: Visibility) => void;
  apps: GiveableApp[];
  turnedOn: UseQueryResult<PluginServer[]>;
  leftOut: Set<string>;
  onApp: (app: string, used: boolean) => void;
  isolation: IsolationChoice;
  personal: boolean;
}) {
  // Public is everyone in this organization, by name where the app knows it.
  const everyone = publicVisibilityWords(useOrganizationAudience());
  return (
    <FieldGroup>
      {templateNote}
      {/* Room above it when a press scrolls back to it, so its label isn't cut by the sheet's edge. */}
      <Field
        className="scroll-mt-6"
        data-invalid={nameError ? true : undefined}
      >
        <FieldLabel htmlFor="new-bot-name">Name</FieldLabel>
        <Input
          autoComplete="off"
          autoFocus
          id="new-bot-name"
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? "new-bot-name-error" : undefined}
          maxLength={80}
          onChange={(event) => onName(event.target.value)}
          // An example, said as one, as the app's other examples are: a bare name read as typed.
          placeholder="Like Expense Review"
          value={name}
        />
        {nameError ? (
          <FieldError id="new-bot-name-error">{nameError}</FieldError>
        ) : null}
      </Field>
      <Field>
        <FieldLabel htmlFor="new-bot-instructions">
          Instructions
          <span className="font-normal text-muted-foreground">Optional</span>
        </FieldLabel>
        <Textarea
          autoComplete="off"
          id="new-bot-instructions"
          maxLength={5000}
          onChange={(event) => onInstructions(event.target.value)}
          placeholder="Review receipts, categorize expenses, and prepare reimbursement reports."
          rows={5}
          value={instructions}
        />
      </Field>
      {modelField}
      {personal ? (
        <BusinessComputerLink />
      ) : (
        <>
          <FieldSet>
            <FieldLegend variant="label">Who can see it</FieldLegend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {VISIBILITY_OPTIONS.map((option) => {
                const Icon = option.icon;
                return (
                  <button
                    aria-pressed={visibility === option.value}
                    className={OPTION_CLASSES}
                    key={option.value}
                    onClick={() => onVisibility(option.value)}
                    type="button"
                  >
                    <Icon className="size-5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block font-medium text-sm">
                        {option.title}
                      </span>
                      <span className="block text-pretty text-muted-foreground text-xs">
                        {option.description ?? everyone}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </FieldSet>
          <IsolatedOption isPublic={visibility === "public"} {...isolation} />
        </>
      )}
      {personal ? (
        <EveryAppList turnedOn={turnedOn} />
      ) : apps.length > 0 ? (
        <FieldSet>
          <FieldLegend variant="label">Connectors it can use</FieldLegend>
          <FieldDescription>
            It always uses the account of whoever is asking.
          </FieldDescription>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {apps.map((app) => (
              // The tile holds the label, and beside Routines an example and a link the box's name
              // must not take in, so they sit outside the label.
              <div
                className={cn(
                  "flex items-center gap-3 rounded-lg bg-muted/50 pr-3 text-sm",
                  app.key === ALWAYS_ON_APP && "sm:col-span-2",
                )}
                key={app.key}
              >
                <label
                  className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-3"
                  htmlFor={`new-bot-app-${app.key}`}
                >
                  <Checkbox
                    checked={!leftOut.has(app.key)}
                    id={`new-bot-app-${app.key}`}
                    onCheckedChange={(checked) =>
                      onApp(app.key, checked === true)
                    }
                  />
                  <PluginLogo logo={app.logo} />
                  <span className="min-w-0 truncate font-medium">
                    {app.displayName}
                  </span>
                </label>
                {app.key === ALWAYS_ON_APP ? <RoutinesAppHint /> : null}
              </div>
            ))}
          </div>
        </FieldSet>
      ) : null}
    </FieldGroup>
  );
}

/**
 * The template the form was filled in from, above the name: what the new Bot still needs from the
 * person, such as an app with their data, and the skills it brings, said where the person will press
 * Create. Remove takes back what the template filled in, leaving anything the person typed, and the
 * form is blank again, as it opens from New Bot.
 *
 * Filled rather than outlined, since it sits on the sheet (`muted`, as the layout skill has a row
 * inside a popover).
 */
function TemplateNote({
  template,
  disabled,
  onRemove,
}: {
  template: BotTemplate;
  disabled: boolean;
  onRemove: () => void;
}) {
  const Icon = templateIcon(template.icon);
  /*
   * Each skill by the slug it will go under: a slug already taken by another skill gives the
   * template's the next free one (`placeTemplateSkills`), and the note names that one, not the
   * template's. Until the skills are read, the template's own.
   */
  const known = useQuery(skillListQueryOptions()).data;
  const places = known
    ? placeTemplateSkills(known, template.skills)
    : template.skills.map((skill) => ({
        wanted: skill.slug,
        slug: skill.slug,
        reused: false,
      }));
  return (
    <Item data-testid="new-bot-template" size="sm" variant="muted">
      <ItemMedia variant="icon">
        <Icon aria-hidden="true" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>From the {template.name} template</ItemTitle>
        <ItemDescription className="line-clamp-none text-pretty">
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
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          aria-label={`Remove the ${template.name} template`}
          disabled={disabled}
          onClick={onRemove}
          size="sm"
          type="button"
          variant="ghost"
        >
          Remove
        </Button>
      </ItemActions>
    </Item>
  );
}

/**
 * The agent the sheet was opened to connect, from a link, above the name: its address as the link
 * gave it, and what comes next. The address step starts with it filled in, where it can still be
 * changed, and nothing is sent until Create Bot. Filled like the template's note, which takes the same
 * place.
 */
function AgentAddressNote({ address }: { address: string }) {
  return (
    <Item data-testid="new-bot-agent-address" size="sm" variant="muted">
      <ItemMedia variant="icon">
        <IconPlugConnected aria-hidden="true" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Connect your own agent</ItemTitle>
        <ItemDescription className="line-clamp-none text-pretty">
          <span className="break-all">{address}</span>
          <span className="block">
            Name the Bot, then choose your agent's framework and check its
            address.
          </span>
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

/**
 * The personal edition's apps: every app that is turned on, by name, with nothing to tick. A new Bot
 * gets all of them, as every Bot has, and turning one off in Connections takes it from every Bot
 * (`EVERY_BOT_REFUSAL` in the server). A box to untick would promise a
 * choice the server doesn't offer.
 */
function EveryAppList({
  turnedOn,
}: {
  turnedOn: UseQueryResult<PluginServer[]>;
}) {
  if (turnedOn.isPending) return null;
  const servers = turnedOn.data ?? [];
  return (
    <FieldSet>
      <FieldLegend variant="label">Connectors it can use</FieldLegend>
      <FieldDescription>
        Enabled connectors are available to every Bot. Manage them in Connectors
        in the sidebar.
      </FieldDescription>
      {turnedOn.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(turnedOn.error, "Couldn't load your connectors.")}
        </p>
      ) : servers.length > 0 ? (
        /*
         * One column that may shrink (`grid-cols-1`, minmax(0, 1fr)) on a phone. With no columns
         * named, the grid's one column grew to its widest row, the Routines row with its example, and
         * every row ran past the sheet's edge at 390px (found in the end-to-end check, 17 Dec 2026).
         */
        <ul
          aria-label="Connectors it can use"
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          {servers.map((server) => (
            <li
              className={cn(
                "flex items-center gap-3 rounded-lg bg-muted/50 p-3 text-sm",
                server.id === ALWAYS_ON_APP && "sm:col-span-2",
              )}
              key={server.id}
            >
              <PluginLogo logo={server.logo} />
              {/* The app's name keeps its room; Routines' example gives way first on a phone. */}
              <span
                className={cn(
                  "min-w-0 truncate font-medium",
                  server.id === ALWAYS_ON_APP && "shrink-0",
                )}
              >
                {server.title}
              </span>
              {server.id === ALWAYS_ON_APP ? <RoutinesAppHint /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </FieldSet>
  );
}

/** The Isolated box's state and what decides whether it can be ticked. */
type IsolationChoice = {
  checked: boolean;
  /** Whether this deployment can make a computer for one Bot. */
  available: boolean;
  /** Whether an administrator lets this person ask for one ("Isolated Bots"). */
  allowed: boolean;
  /** Whether this is OpenBot Cloud (`hostedSignIn`), which gives each person one computer. */
  cloud: boolean;
  onChange: (checked: boolean) => void;
};

/**
 * A computer of its own, asked where the Bot is made.
 *
 * One tick rather than a choice of two, because sharing the person's computer is the answer that
 * needs nothing and costs nothing more; Isolated is the exception somebody opts into. What it means
 * is in the tooltip beside it, and for a public Bot that includes who else ends up on that computer.
 *
 * NEVER HIDDEN. Where it cannot be ticked it is drawn disabled with the reason in place of its
 * summary, so somebody who heard about Isolated Bots finds out here why they cannot have one rather
 * than wondering where it went.
 *
 * A label for the word only, not the whole tile, so the tooltip's button beside it does not tick the
 * box when pressed.
 */
function IsolatedOption({
  checked,
  available,
  allowed,
  cloud,
  isPublic,
  onChange,
}: IsolationChoice & { isPublic: boolean }) {
  const reason = !available
    ? isolationUnavailable(cloud)
    : !allowed
      ? ISOLATION_NOT_ALLOWED
      : null;
  return (
    <FieldSet>
      <FieldLegend variant="label">Its computer</FieldLegend>
      <div className="flex items-start gap-3 rounded-lg bg-muted/50 p-3">
        <Checkbox
          aria-describedby="new-bot-isolated-summary"
          checked={checked && reason === null}
          className="mt-0.5"
          disabled={reason !== null}
          id="new-bot-isolated"
          onCheckedChange={(next) => onChange(next === true)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <label
              className={cn(
                "font-medium text-sm",
                reason === null ? "cursor-pointer" : "opacity-50",
              )}
              htmlFor="new-bot-isolated"
            >
              Isolated
            </label>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    aria-label="What Isolated means"
                    className="text-muted-foreground"
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <IconInfoCircle className="size-3.5" />
                  </Button>
                }
              />
              <TooltipContent className="block text-pretty">
                {isolatedExplained(isPublic)}
              </TooltipContent>
            </Tooltip>
          </div>
          <p
            className="text-pretty text-muted-foreground text-xs"
            id="new-bot-isolated-summary"
          >
            {reason ?? "A computer of its own, instead of sharing yours."}
          </p>
          {cloud && !available ? (
            <BusinessComputerLink className="text-xs" />
          ) : null}
        </div>
      </div>
    </FieldSet>
  );
}

/**
 * Filled rather than outlined, so the list reads as a set of things to pick and not as a stack of
 * cards. The border is there but transparent until chosen, so choosing one never shifts the rows.
 */
export const OPTION_CLASSES =
  "flex w-full items-center gap-3 rounded-lg border border-transparent bg-muted/50 p-3 text-left transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 aria-pressed:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * The frameworks step's heading, in the sheet's header so the list scrolls under it. It takes focus
 * on arrival so keyboard and screen-reader users land on the new question rather than the control
 * on the previous screen.
 */
function RuntimeHeading() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <h2
      className="break-words font-semibold text-lg tracking-tight outline-none"
      ref={heading}
      tabIndex={-1}
    >
      Connect a custom agent
    </h2>
  );
}

/**
 * Choose a custom framework and advance immediately to its connection settings. Its heading is
 * `RuntimeHeading`, above it in the sheet's header. The sheet body scrolls; an inner scroller would
 * give this list a second scrollbar.
 */
export function RuntimeStep({
  onChoose,
}: {
  onChoose: (runtime: Runtime) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {CONNECTION_OPTIONS.map((harness) => (
        <button
          className={OPTION_CLASSES}
          key={harness.id}
          onClick={() => onChoose({ kind: "managed", harness: harness.id })}
          type="button"
        >
          <HarnessMark id={harness.mark} name={harness.name} />
          <span className="min-w-0">
            <span className="block font-medium text-sm">{harness.name}</span>
            <span className="block text-pretty text-muted-foreground text-xs">
              {summaryFor(harness)}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** Where docs/agent-frameworks.md is read, each framework's setup a section of it. */
export const AGENT_FRAMEWORKS_DOCS =
  "https://github.com/CopilotKit/OpenBot/blob/main/docs/agent-frameworks.md";

/**
 * The frameworks whose AG-UI receivers take the Bot's role and tool guidance at full strength only
 * from a caller they trust, by harness id, with the docs section that sets each one up. LangChain is
 * the Python LangGraph receiver, Mastra the Mastra one. "An agent you already run" may be either, so
 * it links both. Every other framework passes the role through as it ships, and gets no hint.
 *
 * Nothing here says what an endpoint declared: the address step can't know that. It says what such a
 * receiver needs, and where to read how to give it.
 */
const TRUSTED_GUIDANCE_SETUP: Record<
  string,
  readonly { name: string; href: string }[]
> = {
  langgraph: [
    { name: "LangGraph", href: `${AGENT_FRAMEWORKS_DOCS}#langgraph` },
  ],
  mastra: [{ name: "Mastra", href: `${AGENT_FRAMEWORKS_DOCS}#mastra` }],
  "byo-url": [
    { name: "LangGraph", href: `${AGENT_FRAMEWORKS_DOCS}#langgraph` },
    { name: "Mastra", href: `${AGENT_FRAMEWORKS_DOCS}#mastra` },
  ],
};

/**
 * What a framework's receiver needs to give the Bot its full role and tool guidance, under the
 * address. Nothing for a framework that needs nothing.
 *
 * Kept below the address's own description and below a failed test, since it is about how the agent
 * is set up and not about this address. The description above it is no longer the field's
 * second-to-last line, so it keeps its own spacing instead of tucking up under the input.
 */
function TrustedGuidanceHint({ harness }: { harness: string | null }) {
  const setup = TRUSTED_GUIDANCE_SETUP[harness ?? "byo-url"];
  if (!setup) return null;
  return (
    <FieldDescription className="text-pretty">
      For the Bot to get its full role and tool guidance, your agent has to
      trust OpenBot. Add your agent's key below, or give the address of a
      listener only OpenBot can reach, with trusted ingress turned on. Set it up
      for{" "}
      {setup.map((entry, index) => (
        // A fragment, not a span: the description underlines only the links that are its children.
        <Fragment key={entry.name}>
          {index > 0 ? " or " : null}
          <a href={entry.href} rel="noopener noreferrer" target="_blank">
            {entry.name}
          </a>
        </Fragment>
      ))}
      .
    </FieldDescription>
  );
}

/**
 * The address step's heading, in the sheet's header so the fields scroll under it, with the
 * framework picked on the step before named above it so the person can see what they are connecting.
 */
function EndpointHeading({ harness }: { harness: string | null }) {
  const chosen = WEB_HARNESSES.find((entry) => entry.id === harness);
  return (
    <div className="flex flex-col gap-3">
      {chosen ? (
        <span className="inline-flex w-fit items-center gap-2 rounded-lg bg-muted/50 py-1 pr-2.5 pl-1.5 text-sm">
          <HarnessMark id={chosen.mark} name={chosen.name} />
          {chosen.name}
        </span>
      ) : null}
      <h2 className="break-words font-semibold text-lg tracking-tight">
        Where can it be reached?
      </h2>
    </div>
  );
}

/**
 * The address of an agent somebody else runs, and the key it sits behind if it has one.
 *
 * Its heading, naming the framework picked on the step before, is `EndpointHeading`, above it in the
 * sheet's header. Nothing below differs by framework but Mastra's: every other one is an AG-UI address,
 * and a Mastra one is the address of the Mastra server itself, so its example and its hint say so.
 *
 * The address takes focus on arrival rather than the heading, as the name does on the first step: it
 * is the one thing this step asks for, and its label says what it is.
 *
 * Whether it answers is checked when Continue is pressed, by the server rather than the browser,
 * because the server is what will dial it on every run. An agent on this machine has to be reachable
 * from there, which is the one thing the browser cannot tell. Why it could not be reached arrives as
 * this field's error.
 */
export function EndpointStep({
  harness,
  endpoint,
  secret,
  endpointError,
  onEndpoint,
  onKey,
}: {
  harness: string | null;
  endpoint: string;
  secret: string;
  endpointError?: Failure;
  onEndpoint: (value: string) => void;
  onKey: (value: string) => void;
}) {
  const mastra = reachedThroughMastra(harness);

  return (
    <div className="flex flex-col gap-6">
      <FieldGroup>
        <Field
          className="scroll-mt-6"
          data-invalid={endpointError ? true : undefined}
        >
          <FieldLabel htmlFor="new-bot-endpoint">Agent address</FieldLabel>
          <Input
            aria-invalid={endpointError ? true : undefined}
            autoComplete="off"
            autoFocus
            id="new-bot-endpoint"
            inputMode="url"
            onChange={(event) => onEndpoint(event.target.value)}
            placeholder={
              mastra
                ? "https://your-mastra-server.example.com"
                : "https://your-agent.example.com/ag-ui"
            }
            value={endpoint}
          />
          {endpointError ? (
            <FieldError className="text-pretty">
              {failureSaid(endpointError)}
            </FieldError>
          ) : mastra ? (
            <FieldDescription className="nth-last-2:mt-0">
              Give the address of your Mastra server. It needs to run one agent,
              and OpenBot's server has to be able to reach it.
            </FieldDescription>
          ) : (
            <FieldDescription className="nth-last-2:mt-0">
              Any agent that speaks AG-UI works. OpenBot connects to it, so it
              has to be reachable from OpenBot's server.
            </FieldDescription>
          )}
          <TrustedGuidanceHint harness={harness} />
        </Field>
        <Field>
          <FieldLabel htmlFor="new-bot-key">
            Key
            <span className="font-normal text-muted-foreground">Optional</span>
          </FieldLabel>
          <Input
            autoComplete="off"
            id="new-bot-key"
            onChange={(event) => onKey(event.target.value)}
            placeholder="Bearer …"
            type="password"
            value={secret}
          />
          <FieldDescription>
            Sent as an <code>Authorization</code> header with every request, and
            stored encrypted.
          </FieldDescription>
        </Field>
      </FieldGroup>
    </div>
  );
}
