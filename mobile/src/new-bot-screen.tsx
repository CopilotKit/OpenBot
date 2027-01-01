import { router, Stack } from "expo-router";
import { type ReactNode, useMemo, useRef, useState } from "react";
import {
  Alert,
  Pressable,
  TextInput,
  type TextInputProps,
  useColorScheme,
  View,
} from "react-native";
import { useCSSVariable } from "uniwind";
import { everyPage, ME, ORGANIZATION_ID } from "./api";
import { listApps } from "./api/generated/apps/apps";
import { listGiveableApps } from "./api/generated/bot-grants/bot-grants";
import type {
  Bot,
  CreateBotRequest,
  ModelCatalogue,
} from "./api/generated/model";
import { finishPaint } from "./bot-finish";
import {
  AppLogo,
  BotOrb,
  FinishPicker,
  FinishPickerTrigger,
  Screen,
  ScrollScreen,
  Text,
  Toggle,
} from "./components";
import { cn } from "./components/cn";
import { weightStyle } from "./components/weight";
import { type FinishName, finishNamed } from "./finishes";
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconDeviceDesktop,
  IconLayoutGrid,
  IconLock,
  IconPlug,
  IconSparkles,
  IconStack2,
  IconUsers,
  IconX,
  type TablerIcon,
} from "./icons";
import { createNewBot } from "./new-bot-apps";
import {
  ALWAYS_ON_APP,
  firstFreeFinish,
  type MakerModel,
  makerGroups,
  modelSaid,
  type NewBotErrors,
  type NewBotOffers,
  type NewBotVisibility,
  newBotRequest,
  resourcesSaid,
  type TemplateFill,
  withoutTemplate,
  withTemplate,
} from "./new-bot-form";
import { giveNewBotApps, offerTemplateSkills } from "./new-bot-settle";
import { queries } from "./queries";
import { queryClient } from "./query-client";
import { BOT_TEMPLATES, type BotTemplate } from "./shared-copy/bot-templates";
import { useLoad } from "./use-load";

/** The orb's seed while the Bot is being made: any stable seed, as a chosen finish draws the same whatever it is. */
const NEW_SEED = "new-bot";

/** New Bot's screens: About, and the four its rows and buttons open. */
type Step = "about" | "templates" | "model" | "sharing" | "resources";

const TITLES: Record<Step, string> = {
  about: "New Bot",
  templates: "Templates",
  model: "Model",
  sharing: "Who can use this Bot?",
  resources: "Connectors & computer",
};

/** An app New Bot can turn on: one the person could give their own Bots, or in the personal edition one turned on. */
export type NewBotApp = { id: string; title: string; logo: string | null };

/** What the person asked for, for the screen to make and settle. */
export type NewBotMade = {
  request: CreateBotRequest;
  /** The apps to give it once it exists. */
  apps: string[];
  /** The template it was made from, whose skills go on it. */
  template?: BotTemplate;
};

/**
 * NEW BOT IN THE NEW DESIGN, the one form every device shows (the web app's bot-maker.tsx), as the design draws it: the
 * orb, which opens the palette of finishes; Name; Instructions, optional, which the Bot runs on (the default line when
 * left empty); the Model and Connectors & computer rows; who can use it; and Create Bot, in the finish chosen.
 * Templates, at the top, fills it in from one of the web app's templates. What it sends is ./new-bot-form.ts; once the
 * Bot exists, the apps turned on are given to it and a template's skills put on it (./new-bot-settle.ts). Today's form
 * (app/new-bot.tsx) stays where the new design is off.
 *
 * The fields don't stop typing at their limit: a phone field counts UTF-16 units, not the server's characters, and a
 * hard stop breaks composed input (Korean, Japanese). Create Bot says what is too long instead, in the server's count.
 */
export function NewBotScreen() {
  const bots = useLoad(queries.bots(), true);
  const deployment = useLoad(queries.deployment(), true).data;
  const personal = deployment?.edition === "personal";
  const catalogue = useLoad(queries.modelCatalogue(), true).data;
  const giveable = useLoad(
    {
      queryKey: ["apps", "giveable"],
      queryFn: async (): Promise<NewBotApp[]> =>
        (
          await everyPage(
            (page) => listGiveableApps(ORGANIZATION_ID, ME, page),
            (page) => page.apps,
          )
        ).map(({ id, title, logo }) => ({ id, title, logo })),
    },
    deployment !== undefined && !personal,
  ).data;
  const turnedOn = useLoad(
    {
      queryKey: ["apps", "turned-on"],
      queryFn: async (): Promise<NewBotApp[]> =>
        (
          await everyPage(
            (page) => listApps(ORGANIZATION_ID, page),
            (page) => page.apps,
          )
        ).map(({ id, title, logo }) => ({ id, title, logo })),
    },
    personal,
  ).data;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function create({ request, apps, template }: NewBotMade) {
    setBusy(true);
    setFailure("");
    try {
      const { bot } = await createNewBot(request);
      // The Bot exists: from here nothing fails the create. The apps first, as the web app waits for them.
      await giveNewBotApps(bot.id, apps);
      const skills = template?.skills ?? [];
      const skillsLanded =
        skills.length === 0
          ? true
          : await offerTemplateSkills(bot.id, skills).then(
              () => true,
              () => false,
            );
      void queryClient.invalidateQueries({ queryKey: ["bots"] });
      router.dismiss();
      router.push({ pathname: "/bot", params: { botId: bot.id } });
      if (!skillsLanded && template)
        Alert.alert(
          `The ${template.name} template's skills weren't added.`,
          "Add them on the Bot's Skills page.",
        );
    } catch (error) {
      setFailure(
        error instanceof Error
          ? error.message
          : "Couldn't create the Bot. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen>
      {/* The form draws its own top, as the design does: its title, Templates or Back, and Close. */}
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollScreen className="gap-0 px-0 pt-0 pb-4">
        <NewBotForm
          bots={bots.data ?? []}
          offers={{
            personal,
            isolatedBots: !personal && deployment?.isolatedBots === true,
          }}
          catalogue={catalogue}
          giveable={giveable ?? []}
          turnedOn={turnedOn ?? []}
          busy={busy}
          failure={failure}
          onCreate={(made) => void create(made)}
          onClose={() => router.back()}
        />
      </ScrollScreen>
    </Screen>
  );
}

/** The form itself, drawn from what it is given: the screen above, and the gallery. */
export function NewBotForm({
  bots,
  offers,
  catalogue,
  giveable,
  turnedOn,
  busy,
  failure,
  onCreate,
  onClose,
  startOpen = false,
  autoFocus = true,
  startStep = "about",
}: {
  /** The person's Bots: a new one may not take their names, and starts in a colour none of them has. */
  bots: readonly Pick<Bot, "name" | "avatarSeed" | "finish">[];
  offers: NewBotOffers;
  /** The models a Bot can run on; undefined until read. */
  catalogue: ModelCatalogue | undefined;
  /** The apps the person could give their Bots (not in the personal edition). */
  giveable: readonly NewBotApp[];
  /** In the personal edition, the connectors turned on, which every Bot has. */
  turnedOn: readonly NewBotApp[];
  busy: boolean;
  failure: string;
  onCreate: (made: NewBotMade) => void;
  onClose: () => void;
  /** The palette open from the start (the gallery). */
  startOpen?: boolean;
  autoFocus?: boolean;
  /** The screen it opens on (the gallery). */
  startStep?: Step;
}) {
  const scheme = useColorScheme();
  const [step, setStep] = useState<Step>(startStep);
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  // The finish the person chose; until they do, the template's, else the first colour none of their Bots has.
  const [chosen, setChosen] = useState<FinishName | null>(null);
  const [filled, setFilled] = useState<FinishName | null>(null);
  const suggested = useMemo(() => firstFreeFinish(bots), [bots]);
  const finish = chosen ?? filled ?? suggested;
  const [open, setOpen] = useState(startOpen);
  const [errors, setErrors] = useState<NewBotErrors>({});
  const [template, setTemplate] = useState<BotTemplate>();
  // What the form held before the first template filled it, given back when the template is removed.
  const before = useRef<TemplateFill | null>(null);
  const [model, setModel] = useState<MakerModel | null>(null);
  const [visibility, setVisibility] = useState<NewBotVisibility>("private");
  // Every app starts off but the Bot's own routines: the person turns on what this Bot may use.
  const [given, setGiven] = useState<ReadonlySet<string>>(
    () => new Set([ALWAYS_ON_APP]),
  );
  const [isolated, setIsolated] = useState(false);
  const paint = finishPaint(finishNamed(finish), scheme);
  const groups = useMemo(() => makerGroups(catalogue), [catalogue]);

  const go = (to: Step) => {
    setOpen(false);
    setStep(to);
  };

  const chooseTemplate = (next: BotTemplate) => {
    const now = { name, instructions, finish: filled ?? suggested };
    before.current ??= now;
    const fill = withTemplate(now, next, bots, chosen !== null);
    setTemplate(next);
    setName(fill.name);
    setInstructions(fill.instructions);
    if (chosen === null) setFilled(next.finish);
    setErrors({});
  };

  const removeTemplate = () => {
    if (!template) return;
    const previous = before.current ?? {
      name: "",
      instructions: "",
      finish: suggested,
    };
    const fill = withoutTemplate(
      { name, instructions, finish },
      template,
      previous,
      bots,
      chosen !== null,
    );
    setName(fill.name);
    setInstructions(fill.instructions);
    setFilled(null);
    before.current = null;
    setTemplate(undefined);
  };

  const create = () => {
    const { errors: found, request } = newBotRequest(
      {
        name,
        instructions,
        finish,
        model: model?.saved ?? null,
        visibility,
        isolated,
      },
      bots,
      offers,
    );
    setErrors(found);
    if (!request) return;
    onCreate({
      request,
      apps: offers.personal
        ? []
        : giveable.filter((app) => given.has(app.id)).map((app) => app.id),
      ...(template ? { template } : {}),
    });
  };

  let body: ReactNode;
  let foot: ReactNode = null;
  if (step === "about") {
    body = (
      <>
        <View className="flex-row gap-[13px]">
          <View style={{ marginTop: 5 }}>
            <FinishPickerTrigger
              seed={NEW_SEED}
              finish={finish}
              name={name.trim() || "New Bot"}
              size={56}
              expanded={open}
              onToggle={() => setOpen((was) => !was)}
            />
          </View>
          <View className="min-w-0 flex-1">
            <FieldLabel text="Name" />
            <Field
              accessibilityLabel="Name"
              placeholder="Name your Bot"
              value={name}
              autoFocus={autoFocus}
              autoCapitalize="words"
              invalid={Boolean(errors.name)}
              signal={paint.badge}
              onChangeText={(next) => {
                setName(next);
                if (errors.name) setErrors((was) => ({ ...was, name: "" }));
              }}
            />
            {errors.name ? <FieldProblem>{errors.name}</FieldProblem> : null}
          </View>
        </View>
        {open ? (
          <View className="mt-3.5">
            <FinishPicker
              value={finish}
              onChoose={(next) => {
                // A new colour shows on the orb with the palette still open; the chosen one again closes it.
                if (next === finish) setOpen(false);
                else setChosen(next);
              }}
            />
          </View>
        ) : null}
        <View className="mt-5">
          <View className="flex-row items-center justify-between gap-2.5">
            <FieldLabel text="Instructions" />
            {template ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${template.name} template`}
                onPress={removeTemplate}
                hitSlop={10}
                className="flex-row items-center gap-[5px] rounded-[3px] px-1.5 py-[3px]"
                style={{ backgroundColor: share(paint.badge, "21") }}
              >
                <Text className="text-[12px] leading-[16px]">
                  {template.name}
                </Text>
                <IconX size={12} color={paint.badge} />
              </Pressable>
            ) : (
              <Text className="text-[12px] text-muted">Optional</Text>
            )}
          </View>
          <Field
            accessibilityLabel="Instructions"
            placeholder="What should this Bot do?"
            value={instructions}
            multiline
            textAlignVertical="top"
            invalid={Boolean(errors.instructions)}
            signal={paint.badge}
            onChangeText={setInstructions}
            style={{ height: 103, minHeight: 76 }}
          />
          {errors.instructions ? (
            <FieldProblem>{errors.instructions}</FieldProblem>
          ) : null}
        </View>
        <View className="-mx-2 mt-3.5">
          <NavRow
            icon={IconStack2}
            label="Model"
            detail={modelSaid(model)}
            onPress={() => go("model")}
          />
          <NavRow
            icon={IconLayoutGrid}
            label="Connectors & computer"
            detail={resourcesSaid(given, giveable, isolated, offers)}
            onPress={() => go("resources")}
          />
        </View>
        {failure ? <FieldProblem>{failure}</FieldProblem> : null}
      </>
    );
    foot = (
      <>
        {offers.personal ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Who can use this Bot, ${visibility === "public" ? "Organization" : "Private"}`}
            disabled={busy}
            onPress={() => go("sharing")}
            className="mr-auto -ml-[7px] min-h-[44px] flex-row items-center gap-[7px] px-[5px]"
          >
            <Glyph
              icon={visibility === "public" ? IconUsers : IconLock}
              size={15}
            />
            <Text weight={480} className="text-[13px] text-muted">
              {visibility === "public" ? "Organization" : "Private"}
            </Text>
            <Glyph icon={IconChevronDown} size={13} />
          </Pressable>
        )}
        <Action
          label={busy ? "Creating…" : "Create Bot"}
          busy={busy}
          paint={paint}
          onPress={create}
        />
      </>
    );
  } else if (step === "templates") {
    body = (
      <Choices label="Templates">
        {BOT_TEMPLATES.map((one) => (
          <Choice
            key={one.id}
            title={one.name}
            detail={one.summary}
            on={template?.id === one.id}
            check={paint.badge}
            leading={
              <BotOrb
                seed={`template:${one.id}`}
                finish={one.finish}
                name={one.name}
                size={32}
              />
            }
            onPress={() => {
              if (template?.id !== one.id) chooseTemplate(one);
              go("about");
            }}
          />
        ))}
      </Choices>
    );
  } else if (step === "model") {
    body = (
      <Choices label="Model">
        <Choice
          title="OpenBot's default"
          detail="Follow the default model."
          on={model === null}
          check={paint.badge}
          leading={<Glyph icon={IconSparkles} size={17} />}
          onPress={() => {
            setModel(null);
            go("about");
          }}
        />
        {groups.map((group) => (
          <View key={group.maker}>
            <Text
              weight={510}
              className="px-2.5 pt-[15px] pb-1.5 text-[12.5px] text-muted"
            >
              {group.maker}
            </Text>
            {group.models.map((one) => (
              <Choice
                key={one.key}
                title={one.label}
                on={model?.key === one.key}
                check={paint.badge}
                onPress={() => {
                  setModel(one);
                  go("about");
                }}
              />
            ))}
          </View>
        ))}
      </Choices>
    );
  } else if (step === "sharing") {
    body = (
      <Choices label="Who can use this Bot?">
        <Choice
          title="Private"
          detail="Only you can see and use this Bot."
          on={visibility === "private"}
          check={paint.badge}
          leading={<Glyph icon={IconLock} size={17} />}
          onPress={() => {
            setVisibility("private");
            go("about");
          }}
        />
        <Choice
          title="Organization"
          detail={
            isolated && offers.isolatedBots
              ? "Everyone in your organization can use this Bot, including its files and sign-ins."
              : "Everyone in your organization can use this Bot."
          }
          on={visibility === "public"}
          check={paint.badge}
          leading={<Glyph icon={IconUsers} size={17} />}
          onPress={() => {
            setVisibility("public");
            go("about");
          }}
        />
      </Choices>
    );
  } else {
    body = (
      <>
        <Text className="mb-[15px] text-[13px] text-muted leading-[20px]">
          {offers.personal
            ? "Every connector you turn on is available to every Bot. Manage them in Connectors, under Account."
            : "Choose which accounts this Bot can use. Add accounts in Connectors, under Account."}
        </Text>
        <View className="-mx-2">
          {offers.personal
            ? turnedOn.map((app) => (
                <SwitchRow
                  key={app.id}
                  leading={<Logo logo={app.logo} />}
                  label={app.title}
                />
              ))
            : giveable.map((app) => (
                <SwitchRow
                  key={app.id}
                  leading={<Logo logo={app.logo} />}
                  label={app.title}
                  on={given.has(app.id)}
                  onChange={(on) =>
                    setGiven((now) => {
                      const next = new Set(now);
                      if (on) next.add(app.id);
                      else next.delete(app.id);
                      return next;
                    })
                  }
                />
              ))}
          {offers.isolatedBots ? (
            <View className="mt-[15px]">
              <SwitchRow
                leading={<Glyph icon={IconDeviceDesktop} size={17} />}
                label="Isolated computer"
                detail="This Bot runs on its own computer at extra cost. People who use it share its files and sign-ins."
                on={isolated}
                onChange={setIsolated}
              />
            </View>
          ) : null}
        </View>
      </>
    );
    foot = <Action label="Done" paint={paint} onPress={() => go("about")} />;
  }

  return (
    <View>
      <View className="flex-row items-center gap-1 pt-2 pr-[13px] pb-2 pl-[19px]">
        {step !== "about" ? (
          // 6 points into the edge, as the web's first icon in the top sits.
          <View className="-ml-1.5">
            <IconPress
              label="Back"
              icon={IconChevronLeft}
              onPress={() => go("about")}
            />
          </View>
        ) : null}
        <Text
          accessibilityRole="header"
          weight={590}
          className="min-w-0 flex-1 text-[18px] leading-[23px]"
          style={{ letterSpacing: -0.67 }}
        >
          {TITLES[step]}
        </Text>
        {step === "about" ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => go("templates")}
            className="min-h-[44px] flex-row items-center gap-[7px] px-[5px]"
          >
            <Glyph icon={IconLayoutGrid} size={15} />
            <Text weight={480} className="text-[13px] text-muted">
              Templates
            </Text>
          </Pressable>
        ) : null}
        <IconPress label="Close" icon={IconX} onPress={onClose} />
      </View>
      <View className="px-[19px] pt-1.5 pb-[18px]">{body}</View>
      {foot ? (
        <View className="flex-row items-center justify-end gap-2.5 px-[19px] pt-1 pb-4">
          {foot}
        </View>
      ) : null}
    </View>
  );
}

/* ---------- Parts, at the design's measured values (the web app's bot-maker.css, a phone's width) ---------- */

/**
 * A finish colour at a share of its strength, as the web app mixes it (`color-mix(… 80%, transparent)`): `alpha` is the
 * share as two hex digits. A colour that already carries its own share is drawn as it is.
 */
function share(colour: string, alpha: string): string {
  return /^#[0-9a-f]{6}$/i.test(colour) ? `${colour}${alpha}` : colour;
}

/** A field's name: 13 points at 530, on 19. */
function FieldLabel({ text }: { text: string }) {
  return (
    <Text weight={530} className="text-[13px] leading-[19px]">
      {text}
    </Text>
  );
}

/** What is wrong with a field, or the create: 12.5 points, in the scheme's danger colour. */
function FieldProblem({ children }: { children: string }) {
  return (
    <Text
      accessibilityRole="alert"
      tone="danger"
      className="mt-1.5 text-[12.5px] leading-[17.5px]"
    >
      {children}
    </Text>
  );
}

/**
 * A field in the design's grey fill: the text colour at 4.2% over the page (#ffffff0c in dark), no edge, 3-point
 * corners, 9 by 11 inside, 44 tall, 16-point type at 420 (a phone's, so iOS doesn't zoom). Focused, it takes the page's
 * ground and an edge in the finish chosen, at 80%.
 */
function Field({
  invalid,
  signal,
  style,
  ...props
}: TextInputProps & { invalid: boolean; signal: string }) {
  const [focused, setFocused] = useState(false);
  const placeholder = useCSSVariable("--color-muted") as string | undefined;
  return (
    <TextInput
      {...props}
      placeholderTextColor={placeholder}
      onFocus={(event) => {
        setFocused(true);
        props.onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        props.onBlur?.(event);
      }}
      className={cn(
        "mt-1.5 min-h-[44px] rounded-[3px] border px-[11px] py-[9px] text-[16px] text-foreground leading-[22px]",
        focused
          ? "bg-background"
          : "bg-foreground/[0.042] dark:bg-white/[0.047]",
        invalid ? "border-danger" : focused ? "" : "border-transparent",
      )}
      style={[
        weightStyle(420),
        focused && !invalid ? { borderColor: share(signal, "cc") } : null,
        style,
      ]}
    />
  );
}

/** A Tabler glyph in the quiet colour. */
function Glyph({ icon: Icon, size }: { icon: TablerIcon; size: number }) {
  const muted = useCSSVariable("--color-muted") as string | undefined;
  return <Icon size={size} color={muted} />;
}

/** An app's logo at the row's 20 points, a plug where it has none or it doesn't load. */
function Logo({ logo }: { logo: string | null }) {
  return (
    <View className="h-5 w-5 items-center justify-center">
      <AppLogo
        logo={logo}
        size={20}
        fallback={<Glyph icon={IconPlug} size={17} />}
      />
    </View>
  );
}

/** An icon button in the top: 44 to touch, its glyph 16. */
function IconPress({
  label,
  icon,
  onPress,
}: {
  label: string;
  icon: TablerIcon;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="h-11 w-11 items-center justify-center"
    >
      <Glyph icon={icon} size={16} />
    </Pressable>
  );
}

/** A row on About that opens a screen, with what is chosen there beside it. */
function NavRow({
  icon,
  label,
  detail,
  onPress,
}: {
  icon: TablerIcon;
  label: string;
  detail: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${detail}`}
      onPress={onPress}
      className="min-h-[44px] flex-row items-center gap-2 rounded-[3px] px-2 py-2.5 active:bg-foreground/[0.047]"
    >
      <Glyph icon={icon} size={17} />
      <Text weight={455} className="flex-1 text-[14px] leading-[20px]">
        {label}
      </Text>
      <Text
        numberOfLines={1}
        weight={410}
        className="max-w-[34%] text-[13px] text-muted"
      >
        {detail}
      </Text>
      <Glyph icon={IconChevronRight} size={14} />
    </Pressable>
  );
}

/** A one-of-many list: each choice a radio in it. */
function Choices({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      className="-mx-2"
    >
      {children}
    </View>
  );
}

/** One choice: what leads it, its name and what it means, and a check in the finish on the one chosen. */
function Choice({
  title,
  detail,
  leading,
  on,
  check,
  onPress,
}: {
  title: string;
  detail?: string;
  leading?: ReactNode;
  on: boolean;
  check: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={detail ? `${title}, ${detail}` : title}
      onPress={onPress}
      className="min-h-[44px] flex-row items-center gap-[13px] rounded-[3px] px-2 py-3 active:bg-foreground/[0.047]"
    >
      {leading}
      <View className="min-w-0 flex-1">
        <Text weight={540} className="text-[14px] leading-[20px]">
          {title}
        </Text>
        {detail ? (
          <Text
            weight={410}
            className="mt-0.5 text-[13px] text-muted leading-[19px]"
          >
            {detail}
          </Text>
        ) : null}
      </View>
      {on ? <IconCheck size={17} color={check} /> : null}
    </Pressable>
  );
}

/**
 * A switch row: an app or the computer, its name and what it means, the switch at the end. Without `onChange`, a
 * connector every Bot has (the personal edition): no switch.
 */
function SwitchRow({
  leading,
  label,
  detail,
  on,
  onChange,
}: {
  leading: ReactNode;
  label: string;
  detail?: string;
  on?: boolean;
  onChange?: (on: boolean) => void;
}) {
  return (
    <View className="min-h-[44px] flex-row items-center gap-[13px] px-2 py-3">
      {leading}
      <View className="min-w-0 flex-1">
        <Text weight={540} className="text-[14px] leading-[20px]">
          {label}
        </Text>
        {detail ? (
          <Text
            weight={410}
            className="mt-0.5 text-[13px] text-muted leading-[19px]"
          >
            {detail}
          </Text>
        ) : null}
      </View>
      {onChange ? (
        <Toggle label={label} value={on ?? false} onValueChange={onChange} />
      ) : null}
    </View>
  );
}

/** The action at the foot, in the finish chosen: Create Bot, or Done on a screen of choices. */
function Action({
  label,
  busy = false,
  paint,
  onPress,
}: {
  label: string;
  busy?: boolean;
  paint: ReturnType<typeof finishPaint>;
  onPress: () => void;
}) {
  // As on the web, it waits only while a create is on its way: an empty name is said beside the field.
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={onPress}
      className="items-center justify-center rounded-[3px] px-[18px] active:opacity-90"
      style={{
        minHeight: 44,
        backgroundColor: paint.textFill,
        borderColor: paint.stroke,
        borderWidth: 1,
      }}
    >
      <Text
        weight={555}
        className="text-[14px] leading-[20px]"
        style={{ color: paint.arrow }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
