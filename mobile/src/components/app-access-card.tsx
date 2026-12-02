import { router } from "expo-router";
import { Button } from "heroui-native/button";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
} from "react";
import { ActivityIndicator, View } from "react-native";
import { useCSSVariable } from "uniwind";
import { ApiError, everyPage, ME, ORGANIZATION_ID } from "../api";
import {
  createAppAccessRequest,
  deleteAppAccessRequest,
} from "../api/generated/app-access-requests/app-access-requests";
import { createApp } from "../api/generated/apps/apps";
import {
  approveBotApp,
  getBotApp,
  giveBotApp,
  readBotApp,
} from "../api/generated/bot-grants/bot-grants";
import {
  getConnection,
  listConnectedAccounts,
  makeConnectedAccountDefault,
} from "../api/generated/connections/connections";
import { getAppsSetting } from "../api/generated/organization-settings/organization-settings";
import { listOrganizationMembers } from "../api/generated/organizations/organizations";
import { answerTeamBotConsent } from "../api/generated/team-bots/team-bots";
import {
  type AdminName,
  type AnotherAccountPrompt,
  type AppAccess,
  type AppPrompt,
  anotherAccountSentence,
  appAccessOf,
  asRefused,
  blockedWhenAsked,
  type CardPress,
  type CardSetting,
  CONSENT_CHOICES,
  type ConnectPrompt,
  type ConsentDecision,
  cardPress,
  cardSentence,
  consentAnswered,
  NOTE_LENGTH,
  namesAnAdmin,
  type OpenApps,
  promptActions,
  SET_UP_ON_COMPUTER,
  sentTo,
  shortLabel,
  signsInFirst,
  type TeamBotConsent,
  URGENCY_LABEL,
  type Urgency,
} from "../app-access";
import { useAppLogo } from "../app-logos";
import { isAdmin } from "../bot-settings";
import { type CarryOnGroup, noteBlocked, wasSeenBlocked } from "../carry-on";
import { type ConnectSteps, connectAccount, returnToFor } from "../connect-app";
import { searchDirectory } from "../directory";
import { IconClock, IconPlug } from "../icons";
import { PHONE_CONNECT } from "../phone-connect";
import { queries } from "../queries";
import { useFocusRefresh } from "../use-focus-refresh";
import { useLoad } from "../use-load";
import { AppLogo } from "./app-logo";
import { cn } from "./cn";
import { Icon } from "./icon";
import { Segmented } from "./segmented";
import { Text } from "./text";

/**
 * What the conversation tells its app cards (the web app's `CardPlace` and conversation context): the carry-on group
 * every card of it joins, the Bot it is with, Bots' names, and which cards are the latest thing in it (nothing said or on
 * its way since, and the Bot not working), the only ones that carry the task on.
 */
export const AppCardsContext = createContext<{
  group: CarryOnGroup;
  /** The Bot the conversation is with, for a step whose answer doesn't name its own. */
  botId: string;
  /** A Bot's name, by its id. */
  botName: (id: string) => string | undefined;
  /** The steps whose cards are the latest thing in the conversation. */
  latest: ReadonlySet<string>;
  /** The person signed in, whose own account a Team Bot may ask for. */
  me?: string;
  /** In a group, the people in it by id, as its members list names them. */
  people?: ReadonlyMap<string, string>;
  /** Why the server refused a turn, by the message it is drawn under. */
  refusals?: ReadonlyMap<string, string>;
} | null>(null);

/** Where a card sits: the step it was drawn for, and whether it is the latest thing in its conversation. */
type CardPlace = { stepId: string; latest: boolean };

/**
 * The app as it stands for this person on this Bot. With actions, read for those (readBotApp, the actions in the
 * body); an OpenBot from before that operation is asked with them in the address, as the web app's card asks.
 */
async function readApp(
  botId: string,
  appId: string,
  actions: string[] | undefined,
): Promise<AppAccess> {
  if (!actions)
    return appAccessOf(await getBotApp(ORGANIZATION_ID, botId, appId));
  try {
    return appAccessOf(
      await readBotApp(ORGANIZATION_ID, botId, appId, { actions }),
    );
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      (error.status !== 404 && error.status !== 405)
    )
      throw error;
    return appAccessOf(
      await getBotApp(ORGANIZATION_ID, botId, appId, { actions }),
    );
  }
}

/** The organization's owners and admins, owners first, for a member told only an admin can take a step. */
async function readAdmins(): Promise<AdminName[]> {
  const members = await everyPage(
    (page) => listOrganizationMembers(ORGANIZATION_ID, page),
    (page) => page.members,
  );
  const withRole = (role: string) =>
    members
      .filter((one) => one.role === role)
      .map((one) => ({ name: one.name, email: one.email }));
  return [...withRole("owner"), ...withRole("admin")];
}

/**
 * An app a Bot couldn't use, in the conversation where it said so, with the one press that fixes it: the web app's
 * app-access card, its sentence and its buttons (../app-access.ts), and once the app is ready, the task carried on
 * (../carry-on.ts). The state is read live, again whenever the conversation is back in view, and every two seconds
 * while a sign-in it started is open.
 */
export function AppAccessCard({
  card,
  stepId,
}: {
  card: AppPrompt;
  /** The step the card was drawn for: what carrying on once is counted against. */
  stepId: string;
}) {
  const cards = useContext(AppCardsContext);
  const place = { stepId, latest: cards?.latest.has(stepId) ?? false };
  if (card.kind === "another")
    return <AnotherAccountCard prompt={card.prompt} />;
  if (card.kind === "consent") return <TeamBotConsentCard {...card.consent} />;
  const botId = card.prompt.agentId ?? cards?.botId ?? "";
  if (!botId)
    return (
      <Frame
        appId={card.prompt.serverId}
        title={card.prompt.title}
        logo={null}
      />
    );
  return <LiveAppAccessCard prompt={card.prompt} botId={botId} place={place} />;
}

function LiveAppAccessCard({
  prompt,
  botId,
  place,
}: {
  prompt: ConnectPrompt;
  botId: string;
  place: CardPlace;
}) {
  const cards = useContext(AppCardsContext);
  const actions = promptActions(prompt);
  const [watching, setWatching] = useState(false);
  const live = useLoad({
    queryKey: ["bots", botId, "apps", prompt.serverId, actions ?? null],
    queryFn: () => readApp(botId, prompt.serverId, actions),
  });
  useFocusRefresh(live.refresh);
  // Watched while a sign-in it started is open: the return trip proves nothing, the app is asked.
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void live.refresh(), 2_000);
    return () => clearInterval(timer);
  }, [watching, live]);

  const deployment = useLoad(queries.deployment()).data;
  const person = useLoad(queries.me()).data?.person;
  const bot = useLoad(queries.bot(botId)).data?.bot;
  const edition = deployment?.edition === "personal" ? "personal" : "team";
  const admin = person ? isAdmin(person.role) : false;
  const appsSetting = useLoad(
    {
      queryKey: ["apps-setting"],
      queryFn: () => getAppsSetting(ORGANIZATION_ID),
    },
    edition === "team",
  );
  const appsOpen =
    edition === "personal"
      ? true
      : appsSetting.data
        ? !appsSetting.data.lockedDown
        : undefined;
  const open: OpenApps | undefined =
    appsOpen === undefined
      ? undefined
      : appsOpen
        ? bot
          ? { owner: bot.mine && bot.ownerless !== true }
          : undefined
        : null;
  const ownerless = bot ? bot.ownerless === true : undefined;
  const access = live.data ? asRefused(live.data, prompt) : null;
  const name = access?.displayName ?? prompt.title;
  const botName = bot?.name ?? cards?.botName(botId);
  const admins =
    useLoad(
      {
        queryKey: ["organization", "admins"],
        queryFn: readAdmins,
        staleTime: 60_000,
      },
      Boolean(
        person &&
          open !== undefined &&
          ownerless !== undefined &&
          access &&
          namesAnAdmin(access, edition, admin, open, ownerless),
      ),
    ).data ?? [];

  // Carrying on, as the web app's `useCarryOn`.
  const group = cards?.group;
  const key = useId();
  useSyncExternalStore(
    group?.subscribe ?? noSubscribe,
    group?.snapshot ?? noSnapshot,
    group?.snapshot ?? noSnapshot,
  );
  const ready = access ? access.state === "ready" : null;
  if (ready === false) noteBlocked(place.stepId);
  const sawBlocked = wasSeenBlocked(place.stepId);
  const asked = blockedWhenAsked(prompt);
  const joins = Boolean(group && place.latest);
  useEffect(() => {
    if (!group) return;
    group.set(
      key,
      joins
        ? {
            stepId: place.stepId,
            app: name,
            ready,
            sawBlocked,
            blockedWhenAsked: asked,
          }
        : null,
    );
  }, [group, key, joins, place.stepId, name, ready, sawBlocked, asked]);
  useEffect(() => () => group?.set(key, null), [group, key]);
  const offer = joins && ready === true && group?.offers(key);

  const setting: CardSetting = {
    ...(botName ? { bot: botName } : {}),
    edition,
    admin,
    admins,
    open: open ?? null,
    ownerless: ownerless ?? false,
  };
  const sentence =
    live.data === undefined && !live.error
      ? null
      : access
        ? open === undefined || ownerless === undefined
          ? null
          : cardSentence(access, prompt, setting, {
              sawBlocked,
              carrying: joins || Boolean(offer),
            })
        : `${name}'s status couldn't be loaded. Try again in a moment.`;
  const press =
    access && open !== undefined && ownerless !== undefined
      ? cardPress(access, {
          actions,
          admin,
          personal: edition === "personal",
          open,
          ownerless,
          bot: botName ?? "this Bot",
        })
      : null;
  const frame = {
    appId: prompt.serverId,
    title: name,
    logo: access?.logo ?? null,
    sentence,
    alert: !access && Boolean(live.error),
  };
  if (access && press)
    return (
      <Press
        frame={frame}
        press={press}
        access={access}
        botId={botId}
        bot={botName ?? "this Bot"}
        actions={actions}
        refresh={live.refresh}
        setWatching={setWatching}
        admins={admins}
      />
    );
  return (
    <Frame
      {...frame}
      trailing={
        offer ? (
          <Capsule
            label="Continue"
            spoken={`Continue now that ${name} is ready`}
            onPress={() => group?.carryOn()}
          />
        ) : null
      }
    />
  );
}

/**
 * The card for an app in a given state, with no read behind it: what the development build's gallery (app/gallery.tsx)
 * draws to show each state, in the same words and with the same press the live card picks.
 */
export function AppAccessCardPreview({
  access,
  prompt,
  setting,
  continues,
}: {
  access: AppAccess;
  prompt: ConnectPrompt;
  setting: CardSetting;
  /** Drawn ready, as the latest thing: Continue, as a card does that wasn't watching when the app became ready. */
  continues?: boolean;
}) {
  const press = cardPress(access, {
    actions: promptActions(prompt),
    admin: setting.admin,
    personal: setting.edition === "personal",
    open: setting.open,
    ownerless: setting.ownerless,
    bot: setting.bot ?? "this Bot",
  });
  const frame = {
    appId: access.key,
    title: access.displayName,
    logo: access.logo,
    sentence: cardSentence(asRefused(access, prompt), prompt, setting, {
      sawBlocked: false,
      carrying: continues === true,
    }),
  };
  if (press)
    return (
      <Press
        frame={frame}
        press={press}
        access={access}
        botId=""
        bot={setting.bot ?? "this Bot"}
        actions={promptActions(prompt)}
        refresh={() => Promise.resolve()}
        setWatching={() => {}}
        admins={setting.admins}
      />
    );
  return (
    <Frame
      {...frame}
      trailing={
        continues ? (
          <Capsule label="Continue" spoken="Continue" onPress={() => {}} />
        ) : null
      }
    />
  );
}

const noSubscribe = () => () => {};
const noSnapshot = () => 0;

/**
 * A sign-in from the card, as the web app's `ConnectInNewTab` starts one: the system browser's sign-in session, and
 * the app asked afterwards. Waiting is said while the browser is open; a key form opens the app's own screen.
 */
function useSignIn(setWatching: (watching: boolean) => void) {
  const [phase, setPhase] = useState<"" | "opening" | "waiting">("");
  const [error, setError] = useState("");
  const deployment = useLoad(queries.deployment()).data;
  const signIn = useCallback(
    async (
      appId: string,
      title: string,
      anotherAccount = false,
    ): Promise<"connected" | "form" | "cancelled" | "failed"> => {
      setError("");
      setPhase("opening");
      const steps: ConnectSteps = {
        ...PHONE_CONNECT,
        open: async (url, returnTo) => {
          setPhase("waiting");
          setWatching(true);
          try {
            return await PHONE_CONNECT.open(url, returnTo);
          } finally {
            setWatching(false);
          }
        },
      };
      try {
        const outcome = await connectAccount(
          appId,
          { returnTo: returnToFor(deployment), anotherAccount },
          steps,
        );
        if (outcome.kind === "form") {
          router.push({
            pathname: "/connection",
            params: { appId, title, connect: "key" },
          });
          return "form";
        }
        if (outcome.kind === "failed") {
          setError(outcome.message);
          return "failed";
        }
        return outcome.kind;
      } catch (failure) {
        setError(
          failure instanceof Error
            ? failure.message
            : "Couldn't connect. Try again.",
        );
        return "failed";
      } finally {
        setPhase("");
      }
    },
    [deployment, setWatching],
  );
  return { phase, error, setError, signIn };
}

/** The key form, on the app's own screen: where a typed key goes, as the web app's Connections page. */
function toKeyForm(appId: string, title: string) {
  router.push({
    pathname: "/connection",
    params: { appId, title, connect: "key" },
  });
}

/** The card's button, and what happens on the way: the web app's `AppAccessAction`. */
function Press({
  frame,
  press,
  access,
  botId,
  bot,
  actions,
  refresh,
  setWatching,
  admins,
}: {
  /** The card it is the press of: the app, and what is said of it. */
  frame: FrameText;
  press: CardPress;
  access: AppAccess;
  botId: string;
  /** The Bot's name, as a screen reader names it on the button. */
  bot: string;
  actions: string[] | undefined;
  refresh: () => Promise<void>;
  setWatching: (watching: boolean) => void;
  admins: readonly AdminName[];
}) {
  const name = access.displayName;
  const sign = useSignIn(setWatching);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const body = actions ? { actions } : undefined;

  const run = async (what: string, work: () => Promise<unknown>) => {
    setBusy(what);
    setError("");
    sign.setError("");
    try {
      await work();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not complete this action.",
      );
    } finally {
      setBusy("");
      await refresh().catch(() => undefined);
    }
  };

  /**
   * After turning it on and giving it, what is left for the person's own account (the web app's `whatIsLeft`): its
   * sign-in, where its tools come with it the sign-in comes first and it is given after; its key form; or nothing.
   */
  const thenConnect = async (giveAgain: () => Promise<unknown>) => {
    const now = await readApp(botId, access.key, undefined);
    if (now.state === "not_granted" && signsInFirst(now)) {
      if ((await sign.signIn(now.key, name)) === "connected") await giveAgain();
      return;
    }
    if (
      now.state === "not_granted" &&
      now.account === "personal" &&
      now.connect === "key" &&
      now.connectedAt === null
    )
      return toKeyForm(now.key, name);
    if (now.state !== "not_connected") return;
    if (now.connect === "key") return toKeyForm(now.key, name);
    await sign.signIn(now.key, name);
  };

  const giving = busy !== "" || sign.phase !== "";
  const said = error || sign.error;
  // Under the sentence: what went wrong, and while a sign-in is open, where it is.
  const notes =
    said || sign.phase === "waiting" ? (
      <>
        {said ? (
          <Text
            tone="danger"
            accessibilityRole="alert"
            className="text-[13px] leading-[18px]"
          >
            {said}
          </Text>
        ) : null}
        {sign.phase === "waiting" ? (
          <Text tone="muted" className="text-[13px] leading-[18px]">
            {`Finish in the browser that opened, then come back to ${name}.`}
          </Text>
        ) : null}
      </>
    ) : null;

  if (press.kind === "elsewhere")
    return (
      <Frame
        {...frame}
        sentence={`${frame.sentence ?? ""} ${SET_UP_ON_COMPUTER}`.trim()}
      />
    );
  if (press.kind === "request")
    return (
      <Request
        frame={frame}
        access={access}
        botId={botId}
        actions={actions}
        refresh={refresh}
        admins={admins}
        notes={notes}
        beside={
          press.addsOwn ? (
            <AddAndConnect
              access={access}
              busy={busy === "connect"}
              disabled={giving}
              run={run}
              thenConnect={thenConnect}
            />
          ) : null
        }
      />
    );

  const onPress = () => {
    switch (press.kind) {
      case "connect":
        if (press.keyForm) return toKeyForm(access.key, name);
        return void run("connect", () => sign.signIn(access.key, name));
      case "allow":
        if (press.label === "Connect") return toKeyForm(access.key, name);
        return void run("allow", async () => {
          if (access.needsConnect) {
            if ((await sign.signIn(access.key, name)) !== "connected") return;
          }
          await giveBotApp(ORGANIZATION_ID, botId, access.key, body);
        });
      case "give":
        return void run("give", async () => {
          const give = () =>
            approveBotApp(ORGANIZATION_ID, botId, access.key, body);
          await give();
          if (access.connect === "key" || !(actions && !signsInFirst(access)))
            await thenConnect(give);
        });
      case "personal":
        return void run("give", async () => {
          const turnOn = () =>
            approveBotApp(ORGANIZATION_ID, botId, access.key);
          await turnOn();
          await thenConnect(turnOn);
        });
    }
  };
  // Said in full to a screen reader, in the web app's words; on the button, only the verb.
  const spoken =
    press.kind === "allow"
      ? `Let ${bot} use ${name}${access.needsConnect ? " after you connect it" : ""}`
      : press.kind === "give"
        ? access.state === "disabled"
          ? `Connect ${name} and give it to ${bot}`
          : `Give ${name} to ${bot}`
        : `${press.label} ${name}`;
  return (
    <Frame
      {...frame}
      trailing={
        <Capsule
          label={shortLabel(press)}
          spoken={spoken}
          busy={giving}
          onPress={onPress}
        />
      }
    >
      {notes}
    </Frame>
  );
}

/**
 * Apps open, on somebody else's Bot: add the app nobody has added and connect their own account to it, in one press,
 * beside the request (the web app's `AddAndConnectAction`).
 */
function AddAndConnect({
  access,
  busy,
  disabled,
  run,
  thenConnect,
}: {
  access: AppAccess;
  busy: boolean;
  disabled: boolean;
  run: (what: string, work: () => Promise<unknown>) => Promise<void>;
  thenConnect: (giveAgain: () => Promise<unknown>) => Promise<void>;
}) {
  const name = access.displayName;
  const adding = access.state === "disabled";
  if (adding && access.source === "address") return null;
  if (!adding && (access.account !== "personal" || access.connectedAt !== null))
    return null;
  const add = async () => {
    const entryId =
      access.source === "catalogue"
        ? `catalogue:${access.key}`
        : (await searchDirectory(name)).find(
            (entry) =>
              entry.appId === null &&
              entry.title.toLocaleLowerCase() === name.toLocaleLowerCase(),
          )?.id;
    if (!entryId)
      throw new Error(`Couldn't find ${name} to add. Find it in Apps.`);
    await createApp(ORGANIZATION_ID, {
      from: "directory",
      directoryEntryId: entryId,
    });
  };
  return (
    <Capsule
      label="Connect"
      spoken={`Connect your own ${name} account`}
      busy={busy}
      disabled={disabled}
      onPress={() =>
        void run("connect", async () => {
          if (adding) await add();
          await thenConnect(() => Promise.resolve());
        })
      }
    />
  );
}

/**
 * A step only an admin can take: asked for, with a note and how urgent it is, and withdrawn (the web app's
 * `RequestAction`). Once asked, it says who it went to.
 */
function Request({
  frame,
  access,
  botId,
  actions,
  refresh,
  admins,
  notes,
  beside,
}: {
  frame: FrameText;
  access: AppAccess;
  botId: string;
  actions: string[] | undefined;
  refresh: () => Promise<void>;
  admins: readonly AdminName[];
  /** What the card says under its sentence already: a sign-in under way, or what went wrong. */
  notes: ReactNode;
  /** Connecting the person's own account, beside the request, where it is theirs to do. */
  beside: ReactNode;
}) {
  const name = access.displayName;
  const [composing, setComposing] = useState(false);
  const [note, setNote] = useState("");
  const [urgency, setUrgency] = useState<Urgency>("not_urgent");
  const [busy, setBusy] = useState<"" | "request" | "withdraw">("");
  const [error, setError] = useState("");
  const sent = sentTo(access.request ? admins : []);
  const run = async (
    what: "request" | "withdraw",
    work: () => Promise<unknown>,
  ) => {
    setBusy(what);
    setError("");
    try {
      await work();
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not complete this action.",
      );
      return false;
    } finally {
      setBusy("");
      await refresh().catch(() => undefined);
    }
  };
  const errorLine = error ? (
    <Text
      tone="danger"
      accessibilityRole="alert"
      className="text-[13px] leading-[18px]"
    >
      {error}
    </Text>
  ) : null;
  if (!access.request && !access.requestKind) return <Frame {...frame} />;
  if (composing && !access.request)
    return (
      <Frame {...frame}>
        <TextField>
          <TextArea
            accessibilityLabel="Note for the admin"
            placeholder="What do you need it for? (optional)"
            maxLength={NOTE_LENGTH}
            value={note}
            onChangeText={setNote}
            autoFocus
          />
        </TextField>
        <Segmented
          label="How urgent"
          value={urgency}
          onChange={setUrgency}
          options={(Object.keys(URGENCY_LABEL) as Urgency[]).map((value) => ({
            value,
            label: URGENCY_LABEL[value],
          }))}
        />
        {errorLine}
        <View className="flex-row items-center justify-end gap-1">
          <Capsule
            label="Cancel"
            spoken="Cancel the request"
            quiet
            disabled={busy !== ""}
            onPress={() => {
              setError("");
              setComposing(false);
            }}
          />
          <Capsule
            label="Send"
            spoken={`Send request for ${name}`}
            busy={busy === "request"}
            onPress={() =>
              void run("request", () =>
                createAppAccessRequest(ORGANIZATION_ID, {
                  botId,
                  appId: access.key,
                  ...(actions ? { actions } : {}),
                  ...(note.trim() ? { note } : {}),
                  ...(urgency === "urgent" ? { urgent: true } : {}),
                }),
              ).then((done) => {
                if (!done) return;
                setComposing(false);
                setNote("");
                setUrgency("not_urgent");
              })
            }
          />
        </View>
      </Frame>
    );
  // Asked already: said under the sentence, with who it went to, and withdrawn from where the button was.
  if (access.request)
    return (
      <Frame
        {...frame}
        trailing={
          <Capsule
            label="Withdraw"
            spoken={`Withdraw request for ${name}`}
            quiet
            busy={busy === "withdraw"}
            onPress={() => {
              const request = access.request;
              if (request)
                void run("withdraw", () =>
                  deleteAppAccessRequest(ORGANIZATION_ID, request.id),
                );
            }}
          />
        }
      >
        <View className="flex-row items-center gap-1.5">
          <Icon icon={IconClock} size={13} color="accent-muted" />
          <Text tone="muted" className="flex-1 text-[13px] leading-[18px]">
            {sent ? `Requested. ${sent}` : "Requested."}
          </Text>
        </View>
        {notes}
        {errorLine}
        {beside ? <View className="flex-row">{beside}</View> : null}
      </Frame>
    );
  return (
    <Frame
      {...frame}
      trailing={
        <Capsule
          label="Request"
          spoken={`Request access to ${name}`}
          onPress={() => {
            setError("");
            setComposing(true);
          }}
        />
      }
    >
      {notes}
      {errorLine}
      {beside ? <View className="flex-row">{beside}</View> : null}
    </Frame>
  );
}

/** The person's accounts at an app, and whether another can be added (the web app's `brokeredAccountsQueryOptions`). */
async function readAccounts(appId: string) {
  const [accounts, connection] = await Promise.all([
    everyPage(
      (page) => listConnectedAccounts(ORGANIZATION_ID, ME, appId, page),
      (page) => page.accounts,
    ),
    getConnection(ORGANIZATION_ID, ME, appId),
  ]);
  return { accounts, canAddAnother: connection.canAddAccount };
}

/**
 * One more account at an app the person already connected, a personal mailbox beside a work one (the web app's
 * `AnotherAccountCard`): its sign-in from the card, and once it is connected, which one Bots use.
 */
function AnotherAccountCard({ prompt }: { prompt: AnotherAccountPrompt }) {
  const cards = useContext(AppCardsContext);
  const botId = prompt.agentId ?? cards?.botId ?? "";
  const app = useLoad(
    {
      queryKey: ["bots", botId, "apps", prompt.serverId, null],
      queryFn: () => readApp(botId, prompt.serverId, undefined),
    },
    botId !== "",
  ).data;
  const listing = useLoad({
    queryKey: ["connections", prompt.serverId, "accounts"],
    queryFn: () => readAccounts(prompt.serverId),
  });
  useFocusRefresh(listing.refresh);
  const [watching, setWatching] = useState(false);
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void listing.refresh(), 2_000);
    return () => clearInterval(timer);
  }, [watching, listing]);
  const sign = useSignIn(setWatching);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = app?.displayName ?? prompt.title;
  const accounts = listing.data?.accounts ?? [];
  const connectedSince = accounts.length > Math.max(prompt.held ?? 1, 1);
  const newest = connectedSince ? accounts.at(-1) : undefined;
  const usedByDefault = accounts.find((account) => account.isDefault);
  const keyApp = app?.connect === "key";
  const said = error || sign.error;
  const sentence =
    listing.data === undefined && !listing.error
      ? null
      : listing.error
        ? `${name}'s accounts couldn't be loaded. Try again in a moment.`
        : anotherAccountSentence(
            name,
            newest,
            usedByDefault,
            listing.data?.canAddAnother ?? false,
          );
  const trailing =
    !listing.data || listing.error ? null : newest ? (
      newest.isDefault ? null : (
        <Capsule
          label="Make default"
          spoken={`Make ${newest.label} the default`}
          busy={busy}
          onPress={() => {
            setBusy(true);
            setError("");
            makeConnectedAccountDefault(
              ORGANIZATION_ID,
              ME,
              prompt.serverId,
              newest.id,
            )
              .catch((failure: unknown) =>
                setError(
                  failure instanceof Error
                    ? failure.message
                    : "Could not complete this action.",
                ),
              )
              .finally(() => {
                setBusy(false);
                void listing.refresh();
              });
          }}
        />
      )
    ) : listing.data.canAddAnother ? (
      <Capsule
        label="Connect"
        spoken={`Connect another ${name} account`}
        busy={sign.phase !== ""}
        onPress={() => {
          if (keyApp)
            return router.push({
              pathname: "/connection",
              params: { appId: prompt.serverId, title: name },
            });
          void sign
            .signIn(prompt.serverId, name, true)
            .then(() => listing.refresh());
        }}
      />
    ) : null;
  return (
    <Frame
      appId={prompt.serverId}
      title={name}
      logo={app?.logo ?? null}
      sentence={sentence}
      alert={Boolean(listing.error)}
      trailing={trailing}
    >
      {said ? (
        <Text
          tone="danger"
          accessibilityRole="alert"
          className="text-[13px] leading-[18px]"
        >
          {said}
        </Text>
      ) : null}
      {sign.phase === "waiting" ? (
        <Text tone="muted" className="text-[13px] leading-[18px]">
          {`Finish in the browser that opened, then come back to ${name}.`}
        </Text>
      ) : null}
    </Frame>
  );
}

/**
 * A Team Bot asking the person whose turn it was to use their own account at an app (the web app's
 * `TeamBotConsentCard`): the ask, and the four answers. Once answered, what that means.
 */
export function TeamBotConsentCard({
  botId,
  serverId,
  message,
}: TeamBotConsent) {
  const [chosen, setChosen] = useState<ConsentDecision | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choose = (decision: ConsentDecision) => {
    setBusy(true);
    setError("");
    answerTeamBotConsent(ORGANIZATION_ID, botId, { serverId, decision })
      .then(() => setChosen(decision))
      .catch((failure: unknown) =>
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not complete this action.",
        ),
      )
      .finally(() => setBusy(false));
  };
  // By its id only: the ask names the app by id, and the organization has it already.
  const logo = useAppLogo(serverId, "", null);
  return (
    <View className="gap-3 rounded-xl border border-border bg-surface px-3.5 py-3">
      <View className="flex-row items-start gap-3">
        <AppMark logo={logo} />
        <Text className="flex-1 text-[15px] leading-5">{message}</Text>
      </View>
      {chosen ? (
        <Text
          tone="muted"
          accessibilityRole="text"
          className="pl-12 text-[13px] leading-[18px]"
        >
          {consentAnswered(chosen)}
        </Text>
      ) : (
        <View className="flex-row flex-wrap gap-2 pl-12">
          {CONSENT_CHOICES.map((choice) => (
            <Capsule
              key={choice.decision}
              label={choice.label}
              spoken={choice.label}
              quiet={choice.decision === "skip"}
              disabled={busy}
              onPress={() => choose(choice.decision)}
            />
          ))}
        </View>
      )}
      {error ? (
        <Text
          tone="danger"
          accessibilityRole="alert"
          className="pl-12 text-[13px] leading-[18px]"
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** What a card says of its app: which app, its logo where OpenBot has one, and the sentence for its state. */
type FrameText = {
  appId: string;
  title: string;
  logo: string | null;
  sentence?: string | null;
  /** The sentence says something couldn't be read: read out as soon as it shows. */
  alert?: boolean;
};

/**
 * The app's mark, as an app icon: its own logo on a quiet tile, found wherever OpenBot has one (../app-logos.ts), a
 * plug only where none does.
 */
function AppMark({ logo }: { logo: string | null }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="size-9 items-center justify-center rounded-[10px] border border-border bg-background"
    >
      <AppLogo
        logo={logo}
        size={22}
        fallback={<Icon icon={IconPlug} size={18} color="accent-muted" />}
      />
    </View>
  );
}

/**
 * The card, as one row: the app's mark, its name and the sentence for its state, and its one press at the end of the
 * row, as a native list row puts its action. What is said after that (a sign-in under way, a request sent, what went
 * wrong) sits under the sentence, in line with it.
 */
function Frame({
  appId,
  title,
  logo,
  sentence,
  alert,
  trailing,
  children,
}: FrameText & { trailing?: ReactNode; children?: ReactNode }) {
  const shown = useAppLogo(appId, title, logo);
  return (
    <View className="rounded-xl border border-border bg-surface px-3.5 py-3">
      <View className="flex-row items-center gap-3">
        <AppMark logo={shown} />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-semibold text-[15px] leading-5">{title}</Text>
          {sentence ? (
            <Text
              tone="muted"
              accessibilityRole={alert ? "alert" : undefined}
              className="text-[13px] leading-[18px]"
            >
              {sentence}
            </Text>
          ) : null}
        </View>
        {trailing}
      </View>
      {children ? <View className="mt-2.5 gap-2 pl-12">{children}</View> : null}
    </View>
  );
}

/**
 * A card's press: a small tonal capsule, as iOS puts an action at the end of a row (the App Store's Get) and Android
 * its tonal button. Only the verb shows; a screen reader hears what it does in full. `quiet` is a press that steps back
 * (Cancel, Withdraw, Skip). While it works, a spinner holds its place, so nothing on the row moves.
 */
function Capsule({
  label,
  spoken,
  onPress,
  busy = false,
  disabled = false,
  quiet = false,
}: {
  label: string;
  spoken: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  quiet?: boolean;
}) {
  const spinner = useCSSVariable("--color-muted") as string | undefined;
  return (
    <Button
      size="sm"
      variant={quiet ? "ghost" : "secondary"}
      className={cn(
        "h-8 rounded-full px-3.5",
        // A quiet press is only its word: no width of its own, so it lines up with what it sits beside.
        !quiet && "min-w-[76px]",
      )}
      hitSlop={8}
      isDisabled={busy || disabled}
      accessibilityLabel={spoken}
      accessibilityState={{ busy, disabled: busy || disabled }}
      onPress={onPress}
    >
      {busy ? (
        <ActivityIndicator size="small" color={spinner} />
      ) : (
        <Button.Label className="font-semibold text-[13px]">
          {label}
        </Button.Label>
      )}
    </Button>
  );
}
