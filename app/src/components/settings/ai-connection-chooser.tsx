import { addressIn, bedrockRegionOf } from "@openbot/shared/ai-providers";
import {
  CHATGPT_DEVICE_CODE_OFF,
  OUTSIDE_STEPS,
} from "@openbot/shared/outside-steps";
import { readUntilOver } from "@openbot/shared/sign-in-wait";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AnimatePresence,
  motion,
  useIsPresent,
  useReducedMotionConfig,
} from "motion/react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { CopyButton } from "@/components/copy-button";
import {
  IconAlertTriangleFilled,
  IconChevronDown,
  IconChevronRight,
  IconCircleCheckFilled,
  IconCloud,
  IconExternalLink,
  IconSparkles,
} from "@/components/icons";
import {
  CHATGPT_DEAD_PAGE,
  ChatGptCodeRefused,
  ChatGptCodeSteps,
  ChatGptPaste,
  ChatGptSettingsLink,
  ChatGptSteps,
  wrongPage,
} from "@/components/settings/chatgpt-browser-sign-in";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type AiConnectionOwner,
  type DescribedConnection,
  describeConnection,
} from "@/lib/ai-connection/describe";
import {
  beginPlanSignIn,
  beginProviderSignIn,
  cancelPlanSignIn,
  cancelProviderSignIn,
  desktopDetail,
  finishesInDesktop,
  finishPlanSignIn,
  finishProviderSignIn,
  type Plan,
} from "@/lib/ai-connection/desktop";
import { connectAttempt } from "@/lib/ai-connection/attempt";
import {
  addAiConnectionMutationOptions,
  type Connected as ConnectedResult,
  type ConnectPhase,
  connectAiMutationOptions,
  connectPersonalAiMutationOptions,
  personalSignInSteps,
  type SignInSteps,
  signInStepsFor,
} from "@/lib/ai-connection/mutations";
import { newId } from "@/lib/new-id";
import {
  AI_PROVIDERS,
  type AiProvider,
  ENDPOINT_PRESETS,
  fixedPreset,
  GOOGLE_SIGN_IN_ENDED,
  hostOf,
  isEndpointAddress,
  isSignIn,
  loginsHere,
  personalLogins,
  providerById,
  providersShownFirst,
  SIGN_IN_MODELS,
  sharedLogins,
  signInRetired,
  signInWords,
} from "@/lib/ai-connection/providers";
import type {
  AiConnectionEntry,
  ConnectionScope,
} from "@/lib/ai-connection/queries";
import {
  awaitSignInRedirect,
  beginSignInRedirect,
  cancelSignInRedirect,
  fallbackMethod,
  signInThroughDesktop,
  takesRedirect,
} from "@/lib/ai-connection/sign-in-redirect";
import type {
  AiConnection,
  AiConnectionInput,
  AiConnectionLogin,
  AiConnectionProvider,
  AiConnectionProviderAnswer,
  AiSignIn,
  AiSignInInputMethod,
} from "@/lib/api/generated/model";
import { mayPass } from "@/lib/api/may-pass";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { ClientError } from "@/lib/client";
import { desktopSignInsQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { markFor } from "@/lib/marks";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { queryClient } from "@/query-client";

/**
 * Choosing an AI connection: the provider list, the way in (a key, an address, or a sign-in), and
 * Connect, which the server checks with the provider before it saves anything. The app's port of
 * OpenBot Desktop's setup window (desktop/src/ProviderPicker.tsx), shared by every place a person
 * connects an AI.
 *
 * TWO KINDS OF CONNECTION. `organization` is the AI every Bot in the organization runs on, which an
 * admin changes in Settings; inside OpenBot Desktop it may be a plan or a provider sign-in Desktop
 * holds. `personal` is a person's own AI on OpenBot Cloud: a key or an address for every provider,
 * and first the setup window's sign-in (a ChatGPT or Claude plan, or an xAI sign-in) wherever the
 * server runs it itself (`signIns`). The server keeps that sign-in for the
 * person and renews it, so never a Desktop-held one there, even inside Desktop: the server runs
 * the person's Bots. Inside Desktop, Desktop only listens for a Claude or ChatGPT plan's redirect,
 * so the person pastes nothing (lib/ai-connection/sign-in-redirect.ts); the sign-in stays the
 * server's.
 *
 * TWO SURFACES. In a dialog (Settings) it draws the dialog's header, body and footer. On a page
 * (onboarding) it draws the same body and buttons inside a card, under the page's own heading.
 */
export type ChooserMode =
  | {
      kind: "organization";
      inDesktop: boolean;
      /**
       * Beside each person's own AI (OpenBot Cloud): this is the organization's, for everyone in
       * it who hasn't connected their own, and the chooser says so.
       */
      organizationWide?: boolean;
      /**
       * On OpenBot Cloud in a plain browser: the admin may share their own sign-in as the
       * organization's AI. `signIns`: the providers the server signs them in to itself, as Connect
       * your AI offers them. `mine`: their own AI where it is a plan or a sign-in the server keeps
       * for them and can use now, which they can share without signing in again.
       */
      share?: {
        signIns: readonly AiConnectionProviderAnswer[];
        mine: AiConnection | null;
      };
      /**
       * Open on this provider's first way in, to fix the connection in use: a Google sign-in
       * OpenBot no longer offers opens on Google Gemini's API key.
       */
      provider?: AiConnectionProviderAnswer;
    }
  | { kind: "personal"; signIns: readonly AiConnectionProviderAnswer[] }
  /**
   * One more connection beside the others, in a list of several (connectAiConnection or
   * connectPersonalAiConnection). Like `personal`, the server runs each sign-in it names in
   * `signIns` (for the organization: startAiSignIn), and every other provider connects with a key
   * or an address. `connected`: the connections already made, one per provider, which choosing
   * replaces. Each reads as connected in the list: what it is, a check, and Default once there are
   * two or more; one that can't run says why and offers Reconnect.
   */
  | {
      kind: "adding";
      scope: ConnectionScope;
      signIns: readonly AiConnectionProviderAnswer[];
      connected: readonly AiConnectionEntry[];
      /** Whose the connected ones are, in their rows' words. The reader's when absent. */
      owner?: AiConnectionOwner;
      /** Open on this provider, to fix its connection: `reconnecting` names it in the title. */
      provider?: AiConnectionProviderAnswer;
      /** And on the connection's own way in, where the provider offers it: a key asks for the key. */
      login?: AiConnectionLogin | null;
      reconnecting?: string;
      /**
       * The organization's list inside OpenBot Desktop, which runs a ChatGPT or Claude plan and a
       * provider sign-in itself: each is offered here as the setup window offers it, beside the
       * sign-ins the server runs (`signIns`, none on Desktop's own OpenBot). Without it a plan
       * connected at setup could never be connected again once removed.
       */
      inDesktop?: boolean;
    };

export type ChooserSurface = "dialog" | "card";

const SurfaceContext = createContext<ChooserSurface>("dialog");

/** The dialog's header, or nothing on a card: the page's own heading says it there. */
function ChooserHeader({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  if (useContext(SurfaceContext) === "card") return null;
  return (
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>{description}</DialogDescription>
    </DialogHeader>
  );
}

function ChooserBody({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  if (useContext(SurfaceContext) === "card")
    return <div className={className}>{children}</div>;
  return (
    <DialogBody className={`mt-4 overflow-y-auto ${className}`}>
      {children}
    </DialogBody>
  );
}

function ChooserFooter({ children }: { children: ReactNode }) {
  if (useContext(SurfaceContext) === "card")
    return (
      <div className="mt-4 flex flex-row items-center justify-end gap-2">
        {children}
      </div>
    );
  return <DialogFooter className="mt-4">{children}</DialogFooter>;
}

/**
 * A card on a page that holds the chooser: the booking calendar's shape (a real control, so the
 * card's fill, never the illustrations' muted panel). The onboarding list uses tighter padding
 * than the connection form.
 */
export function ChooserCard({ children }: { children: ReactNode }) {
  return (
    <SurfaceContext.Provider value="card">
      <div
        className="flex w-full min-w-0 flex-col rounded-2xl border border-border bg-card p-5 text-card-foreground has-data-[ai-provider-list]:p-2"
        data-ai-chooser=""
      >
        {children}
      </div>
    </SurfaceContext.Provider>
  );
}

function ProviderPanel({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      data-ai-provider-panel=""
      exit={{ opacity: 0, transition: { duration: 0.15, ease: EASE_OUT } }}
      inert={!present}
      initial={{ opacity: 0, y: 8 }}
      transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
    >
      {children}
    </motion.div>
  );
}

/**
 * A provider's mark, or OpenBot's neutral sparkles where it has none we may show (Gemini, Grok and
 * Amazon Bedrock: `shared/marks/README.md` says why). Never its first letter: a monogram we drew
 * reads as the vendor's own mark. OpenBot Desktop's setup draws the same (`ProviderPicker.tsx`).
 * The same in the compact picker, the connection summary and the workspace preview as everywhere
 * else.
 */
export function ProviderTile({
  plain = false,
  provider,
  header = false,
}: {
  plain?: boolean;
  provider: AiProvider | undefined;
  header?: boolean;
}) {
  const mark = provider?.mark ?? null;
  const noMark =
    provider && provider.id !== "openai-compatible" && !markFor(mark);
  return (
    <ItemMedia
      className={
        header
          ? "size-8 text-muted-foreground [&_svg]:size-5"
          : plain
            ? "size-6 text-muted-foreground [&_svg]:size-4"
            : undefined
      }
      data-provider-no-mark={noMark ? "" : undefined}
      variant={plain ? "default" : "icon"}
    >
      {provider?.id === "openai-compatible" ? (
        <IconCloud aria-hidden />
      ) : noMark ? (
        <IconSparkles aria-hidden />
      ) : provider ? (
        <HarnessMark
          className={header ? "size-8 rounded-md dark:p-1" : undefined}
          id={mark}
          name={provider.name}
        />
      ) : (
        <IconSparkles />
      )}
    </ItemMedia>
  );
}

export function Details({
  details,
}: {
  details: { label: string; value: string }[];
}) {
  return (
    <ItemGroup className="gap-1">
      {details.map((detail) => (
        <Item key={detail.label} role="listitem" size="xs" variant="muted">
          <ItemContent>
            <ItemTitle className="font-normal text-muted-foreground">
              {detail.label}
            </ItemTitle>
          </ItemContent>
          <ItemActions className="min-w-0">
            <span className="truncate font-medium">{detail.value}</span>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
}

/** What each way in is called on its tab, in the setup window's words. */
function loginLabel(login: AiConnectionLogin): string {
  switch (login) {
    case "plan":
      return "Sign in with my plan";
    case "oauth":
      return "Sign in";
    default:
      return "Use an API key";
  }
}

const ONBOARDING_PROVIDER_NAMES: Partial<Record<AiConnectionProvider, string>> =
  {
    openai: "ChatGPT",
    anthropic: "Claude",
    google: "Gemini",
  };

function onboardingProviderName(provider: AiProvider): string {
  return ONBOARDING_PROVIDER_NAMES[provider.id] ?? provider.name;
}

function onboardingMethod(provider: AiProvider, login: AiConnectionLogin) {
  switch (login) {
    case "plan":
      return {
        title: `Sign in with your ${signInWords(provider.id, login)}`,
        description: "Your Bots run within your plan’s usage limits.",
      };
    case "oauth":
      return {
        title: `Sign in with your ${onboardingProviderName(provider)} account`,
        description: "Approve access so your Bots can use your account.",
      };
    default:
      return {
        title: loginLabel(login),
        description: "API usage is billed to your developer account.",
      };
  }
}

const NO_SIGN_INS: readonly string[] = [];

/** The ways in this chooser offers for a provider. */
function loginsFor(
  provider: AiProvider,
  mode: ChooserMode,
  served: readonly string[],
) {
  if (mode.kind === "personal") return personalLogins(provider, mode.signIns);
  if (mode.kind === "adding") {
    const server = personalLogins(provider, mode.signIns);
    if (!mode.inDesktop) return server;
    // Inside Desktop: its own plan and sign-ins too, in the setup window's order.
    const desktop = loginsHere(provider, true, served);
    return provider.logins.filter(
      (login) => server.includes(login) || desktop.includes(login),
    );
  }
  if (mode.share && !mode.inDesktop)
    return sharedLogins(provider, mode.share.signIns);
  return loginsHere(provider, mode.inDesktop, served);
}

/** The provider row's second line: the setup window's, where its sign-in is offered here. */
function providerSummary(
  provider: AiProvider,
  mode: ChooserMode,
  served: readonly string[],
) {
  if (mode.kind === "organization" && mode.inDesktop) return provider.summary;
  return loginsFor(provider, mode, served).some(isSignIn)
    ? provider.summary
    : provider.keySummary;
}

/**
 * The admin's own sign-in for this provider and way in, where they can share it as it is: their own
 * AI is that provider's plan or sign-in, and it works now.
 */
function keptSignIn(
  mode: ChooserMode,
  provider: AiProvider | undefined,
  login: AiConnectionLogin | null,
): AiConnection | null {
  if (mode.kind !== "organization" || mode.inDesktop || !mode.share)
    return null;
  const mine = mode.share.mine;
  return mine &&
    provider &&
    mine.provider === provider.id &&
    mine.login === login &&
    isSignIn(login)
    ? mine
    : null;
}

/**
 * The note an admin reads before sharing their own sign-in: what it does for everyone else.
 */
function shareNote(provider: AiConnectionProvider, login: AiConnectionLogin) {
  return `Bots across your organization will run on your ${signInWords(provider, login)} for everyone who hasn't connected their own AI.`;
}

/**
 * A sign-in in the browser, while it waits for the person to approve it there. `codeBack`: the
 * person then pastes what the provider gave them here (the code Claude's page shows, or the address
 * ChatGPT sends their browser to). `signInId`: the server's own sign-in, for a person's own AI.
 * `method`: the way in it was started with, where the provider has more than one (ChatGPT).
 * `redirect`: OpenBot Desktop is listening for the provider's redirect, so nothing is pasted.
 */
type Waiting = {
  url: string;
  code?: string | null;
  attemptId?: string;
  signInId?: string;
  codeBack?: boolean;
  method?: AiSignInInputMethod;
  redirect?: boolean;
};

/**
 * How a ChatGPT plan signs in where the server runs it. In a browser, `code` first: a code to enter
 * at ChatGPT, which never lands on a page that won't load. `browser`, the other way: the browser
 * sign-in whose last page won't load, and whose address the person pastes back. Inside OpenBot
 * Desktop, `browser` first: Desktop takes that last page itself, so it loads and nothing is pasted.
 */
type ChatGptWay = "code" | "browser";

const wait = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

export function ChooseConnection({
  connection,
  connectedHere = false,
  initialFocusProvider,
  initialProvider,
  list = "more",
  mode,
  onBack,
  onConnected,
  onProviderChosen,
  onProviderSelectionChange,
  onSelectConnected,
  onFailure,
  scopeOptions,
}: {
  /**
   * Settings leads with six providers. Onboarding leads with a short list of name-only rows.
   */
  list?: "more" | "onboarding";
  /** The connection in use, for its kept keys. Absent when adding one more beside it. */
  connection?: AiConnection;
  /** Restore focus to this provider when the list remounts after a connection. */
  initialFocusProvider?: AiConnectionProviderAnswer;
  /** Keep the selected provider open when onboarding switches connection scope. */
  initialProvider?: AiConnectionProvider;
  mode: ChooserMode;
  /** Back from a chosen provider, or Cancel from the list. Absent: the list has no way back. */
  onBack?: () => void;
  /**
   * Something was connected from this list already, and the list is drawn again with it checked:
   * leaving it is Done, since there is nothing to cancel.
   */
  connectedHere?: boolean;
  onConnected: (connected: ConnectedResult) => void;
  /**
   * The person chose a provider in the list, or a way in for it: with its way in once one is
   * chosen, null while the person still has to pick one (onboarding asks when there are several).
   * Told for the person's own choices only, never for the provider a reconnect opens on.
   */
  onProviderChosen?: (chosen: {
    provider: AiConnectionProvider;
    login: AiConnectionLogin | null;
  }) => void;
  onProviderSelectionChange?: (provider: AiConnectionProvider | null) => void;
  /** Access choices that apply to the selected provider. */
  scopeOptions?: ReactNode;
  /** Onboarding returns to the summary when a working provider is selected. */
  onSelectConnected?: () => void;
  /**
   * Connecting failed, for onboarding's analytics: a sign-in that failed, a code the server
   * refused, the provider's own page pasted in its place, or a connection the server refused.
   * Only fixed reasons and the HTTP status: never what the person typed or what the server said.
   */
  onFailure?: (failure: {
    provider: AiConnectionProvider | null;
    login: AiConnectionLogin | null;
    reason:
      | "sign_in_failed"
      | "code_refused"
      | "wrong_page_pasted"
      | "connect_failed";
    status?: number;
  }) => void;
}) {
  const reduce = useReducedMotionConfig() ?? false;
  const initialFocusRow = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    initialFocusRow.current?.focus();
  }, []);

  const personal = mode.kind === "personal";
  const adding = mode.kind === "adding" ? mode : null;
  // A person's own, or one more in a list: the server runs sign-ins, keys elsewhere, Back to the list.
  const serverOwned = personal || adding !== null;
  // One try for as long as this is open, whichever providers it goes through (lib/ai-connection/attempt.ts).
  const opened = useRef(newId());
  const tryNow = () => connectAttempt(list === "onboarding", opened.current);
  const signInSteps = adding
    ? signInStepsFor(adding.scope)
    : personalSignInSteps;
  const steps: SignInSteps = {
    ...signInSteps,
    start: (provider, method, options) =>
      signInSteps.start(provider, method, { ...options, attempt: tryNow() }),
  };
  const inDesktop = mode.kind === "organization" && mode.inDesktop;
  const organizationWide =
    mode.kind === "organization" && mode.organizationWide === true;
  // The organization's AI on OpenBot Cloud in a plain browser: the admin's own sign-in, shared.
  const share =
    mode.kind === "organization" && !mode.inDesktop && mode.share
      ? mode.share
      : null;
  // The server runs the sign-in (Connect your AI's), never OpenBot Desktop.
  const serverRuns = serverOwned || share !== null;
  // Inside OpenBot Desktop, which can take a plan's redirect for the server's sign-in.
  const inDesktopWindow = desktopShell() !== null;
  // ChatGPT's first way: its browser sign-in where Desktop takes the redirect, a code elsewhere.
  const firstChatGptWay: ChatGptWay =
    serverRuns && inDesktopWindow ? "browser" : "code";
  const [providerId, setProviderId] = useState<AiProvider["id"] | null>(null);
  const provider = providerById(providerId);
  // The sign-ins Desktop runs that this OpenBot serves: one it doesn't name is not offered.
  const served = useQuery(desktopSignInsQueryOptions()).data ?? NO_SIGN_INS;
  const logins = provider ? loginsFor(provider, mode, served) : [];
  const onboarding = list === "onboarding";
  /*
   * The list: the six every picker shows first, then the rest behind Show more
   * (shared/ai-providers.ts). A row with no way in this page can offer (Cloudflare signs in through
   * Desktop) would open onto nothing, so it is listed only once it is connected.
   */
  const isConnected = (row: AiProvider) =>
    adding?.connected.some((one) => one.provider === row.id) === true;
  const shown = providersShownFirst(
    AI_PROVIDERS.filter(
      (row) => loginsFor(row, mode, served).length > 0 || isConnected(row),
    ),
  );
  // A provider already connected is always visible.
  const firstCount = onboarding ? 4 : shown.first.length;
  const remaining = [...shown.first.slice(firstCount), ...shown.more];
  const listed = {
    first: [
      ...shown.first.slice(0, firstCount),
      ...remaining.filter(isConnected),
    ],
    more: remaining.filter((row) => !isConnected(row)),
  };
  /*
   * Open from the start where the row to come back to is behind it (the one just connected, whose
   * focus is restored), so nothing the person had in hand is hidden.
   */
  const [showingMore, setShowingMore] = useState(() =>
    listed.more.some((row) => row.id === initialFocusProvider),
  );
  /*
   * Show more opens the rows below the list's end, which in a dialog is often below its fold: the
   * press brings them into view, the button under them last, so it is plain something opened.
   */
  const showMoreButton = useRef<HTMLButtonElement>(null);
  function showMore(open: boolean) {
    setShowingMore(open);
    if (open && !onboarding)
      requestAnimationFrame(() =>
        showMoreButton.current?.scrollIntoView({ block: "nearest" }),
      );
  }
  const [login, setLogin] = useState<AiConnectionLogin | null>(null);
  /*
   * A plan or a sign-in OpenBot Desktop runs for the organization's list, where the server runs no
   * sign-in for that provider: Desktop signs in, as the organization's chooser does inside Desktop.
   */
  const desktopHeld =
    adding?.inDesktop === true &&
    !!provider &&
    login !== null &&
    isSignIn(login) &&
    !personalLogins(provider, adding.signIns).includes(login);
  const serverRun = serverRuns && !desktopHeld;
  const kept = keptSignIn(mode, provider, login);
  // The admin's own sign-in, offered first in the list when it can be shared as it is.
  const mineProvider = share?.mine
    ? providerById(share.mine.provider)
    : undefined;
  const shareable =
    mineProvider &&
    share?.mine?.login &&
    sharedLogins(mineProvider, share.signIns).includes(share.mine.login)
      ? keptSignIn(mode, mineProvider, share.mine.login)
      : null;
  const preset = provider ? ENDPOINT_PRESETS[provider.id] : undefined;
  /*
   * A preset whose address is the provider's own asks for the key alone. One whose address is the
   * person's own (a LiteLLM proxy) only starts the address, and asks for it and the model as an
   * OpenAI-compatible endpoint does.
   */
  const fixed = provider ? fixedPreset(provider.id) : undefined;
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [region, setRegion] = useState("");
  const [model, setModel] = useState("");
  const [useSaved, setUseSaved] = useState(true);
  const [phase, setPhase] = useState<ConnectPhase>("checking");
  // A sign-in in the browser: waiting for it, done, or failed with its sentence.
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [signInCode, setSignInCode] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  const [signInFailure, setSignInFailure] = useState<Failure | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [chatGptWay, setChatGptWay] = useState<ChatGptWay>(firstChatGptWay);
  /*
   * Desktop couldn't take this provider's redirect (an older Desktop, a busy port, a server from
   * before it took the port): its sign-in is finished by paste, as in a browser.
   */
  const [pasteBack, setPasteBack] = useState(false);
  // The key a TrustedRouter sign-in in Desktop mints: held for the one request that sends it, never drawn.
  const minted = useRef<string | null>(null);
  const attempt = useRef<{
    plan?: Plan;
    attemptId?: string;
    redirectId?: string;
  } | null>(null);
  const run = useRef(0);
  const connect = useMutation(
    adding
      ? addAiConnectionMutationOptions(queryClient, adding.scope)
      : personal
        ? connectPersonalAiMutationOptions(queryClient)
        : connectAiMutationOptions(queryClient),
  );

  /** Stop a sign-in still waiting in the browser, so its tab can't finish into a closed chooser. */
  function stopSignIn() {
    run.current += 1;
    const pending = attempt.current;
    attempt.current = null;
    if (pending?.plan) void cancelPlanSignIn(pending.plan).catch(() => {});
    if (pending?.attemptId)
      void cancelProviderSignIn(pending.attemptId).catch(() => {});
    if (pending?.redirectId) cancelSignInRedirect(pending.redirectId);
    setWaiting(null);
    setSigningIn(false);
  }
  const stopLatest = useRef(stopSignIn);
  stopLatest.current = stopSignIn;
  useEffect(() => () => stopLatest.current(), []);
  // Reconnecting one connection: open on its provider, ready to sign in or take its key.
  const opening = useRef(
    initialProvider ??
      adding?.provider ??
      (mode.kind === "organization" ? mode.provider : undefined),
  );
  const chooseLatest = useRef<
    (next: AiProvider | null, byPerson?: boolean) => void
  >(() => {});
  useEffect(() => {
    const id = opening.current;
    opening.current = undefined;
    if (id) chooseLatest.current(providerById(id) ?? null, false);
  }, []);

  function choose(next: AiProvider | null, byPerson = true) {
    if (
      byPerson &&
      next &&
      onSelectConnected &&
      adding?.connected.some(
        (entry) => entry.provider === next.id && entry.ready,
      )
    ) {
      onSelectConnected();
      return;
    }
    stopSignIn();
    connect.reset();
    setProviderId(next?.id ?? null);
    if (byPerson) onProviderSelectionChange?.(next?.id ?? null);
    const nextLogins = next ? loginsFor(next, mode, served) : [];
    /*
     * Fixing one connection opens on its own way in, and so does choosing a connected one in the
     * list, which replaces it; anything else on the provider's first.
     */
    const own =
      adding?.provider && adding.provider === next?.id
        ? adding.login
        : (adding?.connected.find((entry) => entry.provider === next?.id)
            ?.login ?? null);
    const nextLogin =
      own && nextLogins.includes(own) ? own : (nextLogins[0] ?? null);
    const startLogin = onboarding && nextLogins.length > 1 ? null : nextLogin;
    setLogin(startLogin);
    if (next && byPerson)
      onProviderChosen?.({ provider: next.id, login: startLogin });
    const nextPreset = next ? ENDPOINT_PRESETS[next.id] : undefined;
    const nextKept = keptSignIn(mode, next ?? undefined, nextLogin);
    setApiKey("");
    setBaseUrl(nextPreset?.baseUrl ?? "");
    /*
     * A provider with one address per region starts in the region its saved key was used in, so
     * reconnecting changes nothing the person didn't; otherwise in its first region.
     */
    const savedRegion = next
      ? (connection?.saved ?? [])
          .filter((saved) => saved.provider === next.id)
          .map((saved) => bedrockRegionOf(saved.endpointHost))
          .find((code) => nextPreset?.regions?.some((one) => one.code === code))
      : undefined;
    setRegion(savedRegion ?? nextPreset?.regions?.[0]?.code ?? "");
    setModel(
      nextKept?.model ??
        nextPreset?.model ??
        (next ? SIGN_IN_MODELS[next.id] : "") ??
        "",
    );
    setUseSaved(true);
    setSignedIn(nextKept !== null);
    setSignInFailure(null);
    setSignInCode("");
    setChatGptWay(firstChatGptWay);
    setPasteBack(false);
    minted.current = null;
  }
  chooseLatest.current = choose;

  /** Switch ChatGPT's way in, before a sign-in starts: what failed the other way no longer applies. */
  function chooseChatGptWay(next: ChatGptWay) {
    stopSignIn();
    setSignInFailure(null);
    setSignInCode("");
    setChatGptWay(next);
  }

  function chooseLogin(next: AiConnectionLogin | null) {
    if (next === login) return;
    stopSignIn();
    connect.reset();
    setSignedIn(keptSignIn(mode, provider, next) !== null);
    setSignInFailure(null);
    minted.current = null;
    if (onboarding) {
      setSignInCode("");
      setChatGptWay(firstChatGptWay);
      setPasteBack(false);
    }
    setLogin(next);
    if (provider && next)
      onProviderChosen?.({ provider: provider.id, login: next });
  }

  // A provider whose address is one per region (Amazon Bedrock): the region's.
  const address = fixed ? addressIn(fixed, region) : baseUrl;
  const host = hostOf(address);
  const savedKey =
    provider &&
    (login === "api-key" || login === "endpoint") &&
    (connection?.saved ?? []).some(
      (saved) =>
        saved.provider === provider.id &&
        saved.login === login &&
        (login === "api-key" || saved.endpointHost === host),
    );
  const usingSaved = Boolean(savedKey && useSaved);
  const typedKey = apiKey.trim();
  const typedModel = model.trim();
  /*
   * A sign-in asks for no model, as a key or a plan doesn't: once connected, the conversation's
   * model picker offers every model the provider lists for it. The connection still names one, the
   * model a run uses when nobody picked: the one this sign-in already names where it is being
   * signed in again, so an upgrade changes nothing, and otherwise the provider's usual one.
   */
  // TrustedRouter's sign-in is kept as a key for its own address, so its address names it.
  const signedInAs = provider?.id === "trustedrouter" ? "endpoint" : "oauth";
  const signInModel = (
    (provider && login === "oauth"
      ? ownModel(provider.id, signedInAs)
      : null) ??
    kept?.model ??
    preset?.model ??
    // No address of its own to take one from: the model new Bots run on, as AI Gateway names it.
    (provider ? SIGN_IN_MODELS[provider.id] : undefined) ??
    ""
  ).trim();
  /*
   * A named provider's key asks for no model either (Google Gemini, xAI, TrustedRouter,
   * Privatemode AI): the server reads the provider's listing at its address, and the picker offers
   * every model in it. The connection names the model a run uses when nobody picked: the one this
   * provider's key already names where it is being replaced, so an upgrade changes nothing, and
   * otherwise the preset's. Only an address of the person's own asks for a model by name.
   */
  const endpointModel = fixed
    ? (
        (provider && sameRegionAsSaved(provider.id)
          ? ownModel(provider.id, "endpoint")
          : null) ?? fixed.model
      ).trim()
    : typedModel;

  /*
   * Amazon Bedrock pairs a model with the AWS Region it is called in: an inference profile of one
   * geography (`us.`) isn't callable from another's region. So a connection moved to another region
   * starts on the preset's model, the global profile callable from every region the row offers,
   * and the picker then lists what that region serves. A provider with one address keeps its own.
   */
  function sameRegionAsSaved(id: AiProvider["id"]): boolean {
    if (!fixed?.regions) return true;
    const saved = (connection?.saved ?? []).find(
      (one) => one.provider === id && one.login === "endpoint",
    );
    return !saved || bedrockRegionOf(saved.endpointHost) === region;
  }

  const ready =
    !!provider &&
    !!login &&
    (login === "api-key"
      ? usingSaved || typedKey.length > 0
      : login === "endpoint"
        ? isEndpointAddress(address) &&
          endpointModel.length > 0 &&
          (!fixed || usingSaved || typedKey.length > 0)
        : login === "oauth"
          ? signedIn && signInModel.length > 0
          : signedIn);

  /**
   * The model this provider's sign-in or key already names, in the list or as the connection in
   * use.
   */
  function ownModel(
    id: AiProvider["id"],
    way: "oauth" | "endpoint",
  ): string | null {
    const listed = adding?.connected.find(
      (entry) => entry.provider === id && entry.login === way,
    );
    if (listed) return listed.model;
    return connection?.provider === id && connection.login === way
      ? connection.model
      : null;
  }

  function input(): AiConnectionInput | null {
    if (!provider || !login) return null;
    if (login === "api-key")
      return usingSaved
        ? { provider: provider.id, login, useSavedKey: true }
        : { provider: provider.id, login, apiKey: typedKey };
    if (login === "endpoint")
      return {
        provider: provider.id,
        login,
        baseUrl: address.trim(),
        model: endpointModel,
        ...(usingSaved
          ? { useSavedKey: true }
          : typedKey
            ? { apiKey: typedKey }
            : {}),
      };
    /*
     * TrustedRouter's sign-in, run by the server: its key is kept for the person, for the
     * provider's own address. A plan or an xAI sign-in the server ran connects as itself, below.
     */
    if (
      login === "oauth" &&
      serverOwned &&
      provider.id === "trustedrouter" &&
      preset
    )
      return {
        provider: provider.id,
        login: "endpoint",
        baseUrl: preset.baseUrl,
        model: signInModel,
        useSavedKey: true,
      };
    // TrustedRouter's sign-in ends in a key for its own address, sent exactly as a typed one is.
    if (login === "oauth" && provider.id === "trustedrouter" && preset) {
      if (!minted.current) return null;
      return {
        provider: provider.id,
        login: "endpoint",
        apiKey: minted.current,
        baseUrl: preset.baseUrl,
        model: signInModel,
      };
    }
    if (login === "oauth")
      return { provider: provider.id, login, model: signInModel };
    return { provider: provider.id, login };
  }

  /**
   * The server's own sign-in: start it and open the provider's page. With `finish` poll, read where
   * it stands every `interval` seconds until it is approved, failed or expired. With `finish` code,
   * stop and wait for the person to paste what the provider gave them (`finishCode`). What the
   * provider hands back stays on the server.
   *
   * Inside OpenBot Desktop, a Claude plan and ChatGPT's browser sign-in finish through Desktop's
   * listener instead, with nothing pasted. Where that can't work, the paste, as in a browser.
   */
  async function serverSignIn(
    chosen: AiProvider,
    current: () => boolean,
    method: AiSignInInputMethod | undefined,
  ): Promise<"approved" | "code" | false> {
    let started: AiSignIn | null = null;
    const redirectProvider = chosen.id;
    if (
      (redirectProvider === "anthropic" || redirectProvider === "openai") &&
      takesRedirect({
        inDesktop: inDesktopWindow,
        serverRun,
        provider: redirectProvider,
        login,
        method,
        pasteBack,
      })
    ) {
      const through = await signInThroughDesktop(redirectProvider, {
        begin: beginSignInRedirect,
        start: (loopbackPort) =>
          redirectProvider === "anthropic"
            ? steps.start(redirectProvider, method, { loopbackPort })
            : steps.start(redirectProvider, "browser"),
        wait: awaitSignInRedirect,
        cancel: cancelSignInRedirect,
        finish: steps.finish,
        hold: (redirectId) => {
          attempt.current = redirectId ? { redirectId } : null;
        },
        opened: (signIn) => {
          setWaiting({
            url: signIn.url,
            signInId: signIn.id,
            method: signIn.provider === "openai" ? "browser" : method,
            redirect: true,
          });
          window.open(signIn.url, "_blank", "noopener");
        },
        current,
      });
      if (through.outcome === "stopped") return false;
      if (through.outcome === "approved") return "approved";
      // Desktop can't take it here: from now on this provider signs in as it does today.
      setPasteBack(true);
      const instead = fallbackMethod(redirectProvider);
      if (instead === "device") {
        // ChatGPT: today's first way, its code sign-in, started now; the address stays the other way.
        setChatGptWay("code");
        return serverSignIn(chosen, current, instead);
      }
      started = through.begun;
    }
    const begun =
      started ??
      (await steps.start(chosen.id, method).catch((error: unknown) => {
        // OpenAI gave no code (the server's 422): most often, device code sign-in is off. Said so.
        if (
          method === "device" &&
          error instanceof ClientError &&
          error.status === 422
        )
          throw new Error(CHATGPT_NO_CODE);
        throw error;
      }));
    if (!current()) return false;
    const codeBack = begun.finish === "code";
    setWaiting({
      url: begun.url,
      code: begun.userCode,
      signInId: begun.id,
      codeBack,
      method,
    });
    window.open(begun.url, "_blank", "noopener");
    if (codeBack) return "code";
    const over = await readUntilOver({
      interval: begun.interval,
      read: () => steps.read(begun.id),
      wait,
      wanted: current,
      mayPass,
    });
    if (!over) return false;
    if (over.status === "approved") return "approved";
    throw new Error(over.detail ?? SIGN_IN_DIDNT_FINISH);
  }

  /** `method`: ChatGPT's code sign-in (`device`) in place of its browser sign-in, the server's default. */
  async function signIn(method?: AiSignInInputMethod) {
    if (!provider || !login) return;
    stopSignIn();
    const mine = run.current;
    const current = () => run.current === mine;
    setSigningIn(true);
    setSignInFailure(null);
    setSignedIn(false);
    try {
      if (serverRun) {
        const reached = await serverSignIn(provider, current, method);
        if (!reached) return;
        // The provider's page gives the person a code to paste here; the field waits for it.
        if (reached === "code") {
          setSigningIn(false);
          return;
        }
      } else if (login === "plan") {
        const plan: Plan = provider.id === "anthropic" ? "claude" : "chatgpt";
        attempt.current = { plan };
        const { url } = await beginPlanSignIn(plan);
        if (!current()) return;
        // A Desktop older than Claude's loopback sign-in sends Claude's code page: paste it here.
        const codeBack = plan === "claude" && !finishesInDesktop(url);
        setWaiting({ url, codeBack });
        window.open(url, "_blank", "noopener");
        if (codeBack) {
          setSigningIn(false);
          return;
        }
        // Otherwise the browser comes back to Desktop, and it finishes on its own.
        await finishPlanSignIn(plan);
      } else {
        const begun = await beginProviderSignIn(
          provider.id as "xai" | "cloudflare" | "trustedrouter",
        );
        if (!current()) {
          void cancelProviderSignIn(begun.attemptId).catch(() => {});
          return;
        }
        attempt.current = { attemptId: begun.attemptId };
        setWaiting({
          url: begun.url,
          code: begun.userCode,
          attemptId: begun.attemptId,
        });
        window.open(begun.url, "_blank", "noopener");
        const finished = await finishProviderSignIn(begun.attemptId);
        if (!current()) return;
        minted.current = finished?.apiKey ?? null;
        if (provider.id === "trustedrouter" && !minted.current) {
          throw new Error(SIGN_IN_DIDNT_FINISH);
        }
      }
      if (!current()) return;
      attempt.current = null;
      setWaiting(null);
      setSignedIn(true);
      setSigningIn(false);
      connectSignedIn();
    } catch (error) {
      if (!current()) return;
      attempt.current = null;
      setWaiting(null);
      setSigningIn(false);
      setSignInFailure(failureOf(error, "Couldn't sign in. Try again."));
      failed("sign_in_failed", error);
    }
  }

  /**
   * Send the code the provider's page gave the person (`given`, when it came straight from a paste,
   * or what is in the box): to the server, or to Desktop's Claude plan.
   */
  async function finishCode(given?: string) {
    const mine = run.current;
    const signInId = waiting?.signInId;
    const pasted = (given ?? signInCode).trim();
    if (!pasted) return;
    setSignInFailure(null);
    // OpenAI's own sign-in page, pasted in place of the page it lands on: said here, nothing sent.
    const wrong =
      signInId && provider?.id === "openai" ? wrongPage(pasted) : null;
    if (wrong) {
      setSignInFailure({ message: wrong });
      failed("wrong_page_pasted");
      return;
    }
    setSigningIn(true);
    try {
      if (signInId) {
        const status = await steps.finish(signInId, pasted);
        if (run.current !== mine) return;
        if (status.status !== "approved")
          throw new Error(status.detail ?? SIGN_IN_DIDNT_FINISH);
      } else await finishPlanSignIn("claude", pasted);
      if (run.current !== mine) return;
      attempt.current = null;
      setWaiting(null);
      setSignInCode("");
      setSignedIn(true);
      connectSignedIn();
    } catch (error) {
      if (run.current !== mine) return;
      setSignInFailure(failureOf(error, "Couldn't sign in. Try again."));
      failed(
        signInId && error instanceof ClientError && error.status === 400
          ? "code_refused"
          : "sign_in_failed",
        error,
      );
      /*
       * The server refused what was pasted (400: from another sign-in, or with no code in it) and
       * the sign-in waits on: the box stays open for the right one. Anything else, a sign-in that
       * failed or expired, ends the attempt and it starts again.
       */
      if (signInId && error instanceof ClientError && error.status === 400)
        return;
      attempt.current = null;
      setWaiting(null);
    } finally {
      if (run.current === mine) setSigningIn(false);
    }
  }

  function submit() {
    const body = input();
    if (!ready || !body) return;
    send(body);
  }

  /**
   * A sign-in that just succeeded connects at once, with the call Connect makes: a sign-in looked
   * finished, and a person who left the page then lost it, since nothing is saved until the
   * connection is. A connect that fails says why under the sign-in, and Connect tries it again.
   * Sharing the admin's own sign-in with everyone still waits for its own button, which says so.
   */
  function connectSignedIn() {
    if (share) return;
    const body = input();
    if (!body || (login === "oauth" && signInModel.length === 0)) return;
    send(body);
  }

  /**
   * Share the admin's own sign-in as it is, from the list: no sign-in again. An xAI
   * sign-in runs on the model their own AI names, or the provider's usual one.
   */
  function shareMine(mine: AiConnection) {
    // The server's answer can name a provider this app doesn't know: that one isn't offered.
    const known = providerById(mine.provider)?.id;
    if (!known || (mine.login !== "plan" && mine.login !== "oauth")) return;
    const named = mine.model ?? ENDPOINT_PRESETS[known]?.model;
    if (mine.login === "oauth" && !named) return;
    send(
      mine.login === "oauth" && named
        ? { provider: known, login: mine.login, model: named }
        : { provider: known, login: mine.login },
    );
  }

  function failed(
    reason: Parameters<NonNullable<typeof onFailure>>[0]["reason"],
    error?: unknown,
  ) {
    onFailure?.({
      provider: provider?.id ?? null,
      login,
      reason,
      ...(error instanceof ClientError ? { status: error.status } : {}),
    });
  }

  function send(body: AiConnectionInput) {
    if (connect.isPending) return;
    connect.mutate(
      {
        input: body,
        desktop: inDesktop || adding?.inDesktop === true,
        onPhase: setPhase,
        attempt: tryNow(),
      },
      {
        onSuccess: (connected) => {
          minted.current = null;
          opened.current = newId();
          setApiKey("");
          onConnected(connected);
        },
        onError: (error) => failed("connect_failed", error),
      },
    );
  }

  const busy = connect.isPending;
  const pendingLabel =
    phase === "starting"
      ? `Starting ${provider?.id === "anthropic" ? "Claude" : "ChatGPT"}…`
      : phase === "finishing"
        ? "Finishing…"
        : `Checking with ${provider?.name ?? "the provider"}…`;
  const resetFailure = () => {
    if (connect.error) connect.reset();
  };
  /*
   * Back from a chosen provider: to the dialog's previous screen for the organization's AI, as it
   * always was; to the list for a person's own, and for any chooser with no screen before it (on a
   * page, as onboarding's Your AI is), so a chosen provider always has a way back.
   */
  // Reconnecting one connection has no list to go back to: Back is the dialog's.
  const back =
    provider && !adding?.provider && (serverOwned || !onBack)
      ? () => {
          if (onboarding && logins.length > 1 && login) chooseLogin(null);
          else choose(null);
        }
      : onBack;
  const providerList = onboarding && !provider;
  const footerButtonSize = onboarding ? "default" : "sm";
  const chatGptPlan =
    serverRun && provider?.id === "openai" && login === "plan";
  const chatGptCode = chatGptPlan && chatGptWay === "code";
  const startSignIn = () => (chatGptCode ? signIn("device") : signIn());
  const confirmingShare = onboarding && share && signedIn && isSignIn(login);
  const panelKey = provider
    ? `${provider.id}:${confirmingShare ? "confirm" : (login ?? "method")}`
    : "providers";

  /** One provider's row: in the list, or alone once it is chosen. */
  function renderRow(row: AiProvider) {
    const name = onboarding ? onboardingProviderName(row) : row.name;
    if (onboarding && provider) {
      return (
        <Item className="p-0" key={row.id} size="sm">
          <ProviderTile header plain provider={row} />
          <ItemContent>
            <h2 className="font-medium text-base">{name}</h2>
          </ItemContent>
        </Item>
      );
    }

    // In the list, one already connected reads as connected (adding several).
    const entry = provider
      ? undefined
      : adding?.connected.find((one) => one.provider === row.id);
    return (
      <Item
        key={row.id}
        render={
          /*
           * Changing one connection keeps to its provider: picking another here would connect
           * that one beside it instead of changing this one.
           */
          provider && adding?.provider ? (
            <div />
          ) : (
            <button
              disabled={busy}
              onClick={() => choose(provider ? null : row)}
              ref={
                row.id === initialFocusProvider ? initialFocusRow : undefined
              }
              type="button"
            />
          )
        }
        // A button centres its text; a row reads from the left like every other.
        className="text-left"
        size={onboarding ? "xs" : "sm"}
        variant={onboarding ? "default" : "muted"}
      >
        <ProviderTile plain={onboarding} provider={row} />
        <ItemContent>
          <ItemTitle>
            {name}
            {entry?.isDefault && adding && adding.connected.length > 1 ? (
              <span className="font-normal text-muted-foreground text-xs">
                Default
              </span>
            ) : null}
          </ItemTitle>
          {!providerList || entry ? (
            <ItemDescription>
              {!entry ? (
                providerSummary(row, mode, served)
              ) : entry.ready ? (
                describeConnection(entry, adding?.owner)?.summary
              ) : (
                <span className="text-destructive">
                  {entry.problem?.detail}
                </span>
              )}
            </ItemDescription>
          ) : null}
        </ItemContent>
        <ItemActions>
          {provider && adding?.provider ? null : provider ? (
            <span className="text-muted-foreground text-xs">Change</span>
          ) : entry && !entry.ready ? (
            <>
              <IconAlertTriangleFilled
                aria-hidden
                className="size-4 text-destructive"
              />
              <span className="text-muted-foreground text-xs">
                {signInRetired(entry)
                  ? GOOGLE_SIGN_IN_ENDED.action
                  : "Reconnect"}
              </span>
            </>
          ) : entry ? (
            <IconCircleCheckFilled
              aria-label="Connected"
              className="size-5 text-success"
              role="img"
            />
          ) : (
            <IconChevronRight
              aria-hidden
              className="size-4 text-muted-foreground"
            />
          )}
        </ItemActions>
      </Item>
    );
  }

  const moreTrigger = (
    <CollapsibleTrigger
      render={
        <Button
          className={
            onboarding
              ? "w-full justify-between px-3 text-muted-foreground"
              : "self-start"
          }
          ref={showMoreButton}
          size="sm"
          variant="ghost"
        />
      }
    >
      {onboarding ? "More providers" : showingMore ? "Show less" : "Show more"}
      <IconChevronDown
        aria-hidden
        className="transition-transform in-data-[panel-open]:rotate-180"
        data-icon="inline-end"
      />
    </CollapsibleTrigger>
  );

  const panel = (
    <>
      <ChooserBody
        className={
          onboarding && provider
            ? "flex flex-1 flex-col gap-6"
            : "flex flex-col gap-4"
        }
      >
        {!provider && shareable?.provider && shareable.login ? (
          <ShareMine
            busy={busy}
            login={shareable.login}
            onShare={() => shareMine(shareable)}
            provider={providerById(shareable.provider)}
          />
        ) : null}
        <fieldset
          aria-label="AI provider"
          className={`m-0 flex min-w-0 flex-col border-0 p-0 ${providerList ? "gap-0" : "gap-2"}`}
          data-ai-provider-list={providerList ? "" : undefined}
        >
          {(provider ? [provider] : listed.first).map(renderRow)}
          {provider || listed.more.length === 0 ? null : (
            <Collapsible
              className={
                onboarding
                  ? "mt-1 border-t border-border pt-1"
                  : "flex flex-col gap-2"
              }
              onOpenChange={showMore}
              open={showingMore}
            >
              {onboarding ? moreTrigger : null}
              <CollapsibleContent
                className={onboarding ? "flex flex-col" : "flex flex-col gap-2"}
              >
                {listed.more.map(renderRow)}
              </CollapsibleContent>
              {onboarding ? null : moreTrigger}
            </Collapsible>
          )}
        </fieldset>

        {provider && scopeOptions ? (
          <fieldset
            disabled={busy || signingIn || waiting !== null || signedIn}
          >
            {scopeOptions}
          </fieldset>
        ) : null}

        {onboarding && provider && logins.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This provider is unavailable for this connection.
          </p>
        ) : null}

        {onboarding && provider && !login && logins.length > 0 ? (
          <section
            aria-label="Choose how to connect"
            className="grid auto-rows-fr gap-3"
          >
            {logins.map((option) => {
              const method = onboardingMethod(provider, option);
              return (
                <Item
                  className="text-left"
                  key={option}
                  render={
                    <button
                      aria-describedby={`ai-method-description-${option}`}
                      aria-label={method.title}
                      onClick={() => chooseLogin(option)}
                      type="button"
                    />
                  }
                  size="sm"
                  variant="outline"
                >
                  <ItemContent>
                    <ItemTitle>{method.title}</ItemTitle>
                    <ItemDescription id={`ai-method-description-${option}`}>
                      {method.description}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight
                      aria-hidden
                      className="size-4 text-muted-foreground"
                    />
                  </ItemActions>
                </Item>
              );
            })}
          </section>
        ) : null}
        {provider && login && confirmingShare ? (
          <section className="flex flex-col gap-3">
            <h3 className="font-medium text-base">Connect for everyone</h3>
            <p className="flex items-center gap-2 text-sm">
              <IconCircleCheckFilled
                aria-hidden
                className="size-4 shrink-0 text-success"
              />
              You're signed in with your {signInWords(provider.id, login)}.
            </p>
            <p className="text-muted-foreground text-sm">
              {shareNote(provider.id, login)}
            </p>
          </section>
        ) : provider && login ? (
          <FieldGroup className={onboarding ? "gap-6" : "gap-4"}>
            {!onboarding && logins.length > 1 ? (
              <Tabs
                onValueChange={(value) =>
                  chooseLogin(value as AiConnectionLogin)
                }
                value={login}
              >
                <TabsList aria-label="How OpenBot signs in" className="w-full">
                  {logins.map((option) => (
                    <TabsTrigger disabled={busy} key={option} value={option}>
                      {loginLabel(option)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            ) : null}

            {login === "plan" || login === "oauth" ? (
              <SignInFields
                busy={busy || signingIn}
                code={signInCode}
                failure={signInFailure}
                kept={kept !== null && signedIn}
                login={login}
                onCancel={stopSignIn}
                onCode={(value) => {
                  // A new paste or edit: what was wrong with the last one no longer applies.
                  setSignInCode(value);
                  setSignInFailure(null);
                }}
                onFinishCode={finishCode}
                serverRun={serverRun}
                desktopListens={serverRun && inDesktopWindow && !pasteBack}
                noPaste={
                  waiting
                    ? waiting.redirect === true
                    : takesRedirect({
                        inDesktop: inDesktopWindow,
                        serverRun,
                        provider: provider.id,
                        login,
                        method:
                          provider.id === "openai" && chatGptWay === "code"
                            ? "device"
                            : undefined,
                        pasteBack,
                      })
                }
                chatGptWay={chatGptWay}
                onChatGptWay={chooseChatGptWay}
                onSignIn={startSignIn}
                provider={provider}
                onboarding={onboarding}
                signedIn={signedIn}
                waiting={waiting}
              />
            ) : null}

            {!onboarding && share && isSignIn(login) ? (
              <p className="text-muted-foreground text-sm">
                {shareNote(provider.id, login)}
              </p>
            ) : null}

            {login === "endpoint" && !fixed ? (
              <Field>
                <FieldLabel htmlFor="ai-connection-address">Address</FieldLabel>
                <Input
                  aria-invalid={
                    baseUrl.trim().length > 0 && !isEndpointAddress(baseUrl)
                  }
                  autoComplete="off"
                  disabled={busy}
                  id="ai-connection-address"
                  onChange={(event) => {
                    resetFailure();
                    setBaseUrl(event.target.value);
                  }}
                  placeholder="https://api.example.com/v1"
                  spellCheck={false}
                  value={baseUrl}
                />
                <FieldDescription>
                  {preset
                    ? `Your ${provider.name} proxy's address.`
                    : "The address of a server that speaks OpenAI's API."}
                </FieldDescription>
              </Field>
            ) : null}

            {login === "endpoint" && !fixed ? (
              <Field>
                <FieldLabel htmlFor="ai-connection-model">
                  Model name
                </FieldLabel>
                <Input
                  autoComplete="off"
                  disabled={busy}
                  id="ai-connection-model"
                  onChange={(event) => {
                    resetFailure();
                    setModel(event.target.value);
                  }}
                  placeholder="The name the server knows it by"
                  spellCheck={false}
                  value={model}
                />
              </Field>
            ) : null}

            {login === "endpoint" && fixed?.regions ? (
              <Field>
                <FieldLabel htmlFor="ai-connection-region">Region</FieldLabel>
                <Select
                  disabled={busy}
                  items={Object.fromEntries(
                    fixed.regions.map((one) => [one.code, one.name]),
                  )}
                  onValueChange={(value) => {
                    resetFailure();
                    if (typeof value === "string") setRegion(value);
                  }}
                  value={region}
                >
                  <SelectTrigger className="w-full" id="ai-connection-region">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {fixed.regions.map((one) => (
                        <SelectItem key={one.code} value={one.code}>
                          {one.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <FieldDescription>
                  The AWS Region your Bots' models run in.
                </FieldDescription>
              </Field>
            ) : null}

            {login === "api-key" || login === "endpoint" ? (
              <KeyFields
                apiKey={apiKey}
                busy={busy}
                keyLink={login === "endpoint" ? preset : undefined}
                label={
                  login === "endpoint" && !fixed
                    ? preset
                      ? `${provider.name} API key, if it needs one`
                      : "API key, if it needs one"
                    : `${provider.name} API key`
                }
                onApiKey={(value) => {
                  resetFailure();
                  setApiKey(value);
                }}
                onUseSaved={(value) => {
                  resetFailure();
                  setUseSaved(value);
                }}
                savedKey={Boolean(savedKey)}
                useSaved={usingSaved}
              />
            ) : null}

            {provider.id === "anthropic" && login === "plan" ? (
              <p className="text-muted-foreground text-xs">
                A Claude plan carries a separate monthly pool of Agent SDK
                credits. When that pool is empty, Bots stop until it renews or
                you add API credits.
              </p>
            ) : null}
          </FieldGroup>
        ) : null}

        {connect.error ? <ConnectFailure error={connect.error} /> : null}
      </ChooserBody>
      {back || provider ? (
        <ChooserFooter>
          {back ? (
            <Button
              className={onboarding ? "mr-auto" : undefined}
              disabled={busy}
              onClick={() => {
                stopSignIn();
                back();
              }}
              size={footerButtonSize}
              type="button"
              variant="ghost"
            >
              {provider ? "Back" : connectedHere ? "Done" : "Cancel"}
            </Button>
          ) : null}
          {onboarding &&
          provider &&
          isSignIn(login) &&
          !signedIn &&
          !waiting ? (
            <SignInButton
              busy={busy || signingIn}
              chatGptPlan={chatGptPlan}
              onClick={startSignIn}
              primary
              provider={provider}
              retryCode={chatGptCode && Boolean(signInFailure)}
            />
          ) : null}
          {provider &&
          (!onboarding || (login && (!isSignIn(login) || signedIn))) ? (
            <Button
              disabled={!ready || busy}
              size={footerButtonSize}
              type="submit"
            >
              {busy
                ? pendingLabel
                : confirmingShare
                  ? "Connect for everyone"
                  : share && login && isSignIn(login)
                    ? `Use my ${signInWords(provider.id, login)} for everyone`
                    : "Connect"}
            </Button>
          ) : null}
        </ChooserFooter>
      ) : null}
    </>
  );
  // On a wide screen, keep the ways into the same provider steady as the person switches.
  const panelContent =
    onboarding && provider && login && logins.length > 1 ? (
      <div className="flex flex-col lg:min-h-148">{panel}</div>
    ) : (
      panel
    );

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <ChooserHeader
        description={
          provider
            ? adding
              ? "OpenBot checks the connection before it saves it. Nothing changes if the check fails."
              : "OpenBot checks the connection before it switches. Nothing changes if the check fails."
            : adding
              ? "Choose another AI your Bots can use. The ones already connected keep working."
              : personal
                ? "Choose the AI your Bots use when they work for you. It's yours alone."
                : organizationWide
                  ? "Choose an AI for everyone in your organization. Bots use it for anyone who hasn't connected their own."
                  : "Choose the AI your Bots use. OpenBot keeps running while it switches."
        }
        title={
          adding
            ? adding.reconnecting
              ? `Reconnect ${adding.reconnecting}`
              : "Connect another AI"
            : personal
              ? "Connect your AI"
              : organizationWide
                ? connection && describeConnection(connection)
                  ? "Change your organization's AI"
                  : "Set up your organization's AI"
                : "Change AI connection"
        }
      />
      {onboarding && !reduce ? (
        <AnimatePresence initial={false} mode="wait">
          <ProviderPanel key={panelKey}>{panelContent}</ProviderPanel>
        </AnimatePresence>
      ) : (
        panelContent
      )}
    </form>
  );
}

/**
 * Connect refused: the sentence for the person, and Desktop's technical output behind a disclosure
 * when prepare kept it (`Problem.detail`). Same two registers as Desktop's `InlineFailure`.
 */
function ConnectFailure({ error }: { error: { readonly message: string } }) {
  const detail = desktopDetail(error);
  return (
    <div className="flex flex-col gap-1 text-sm" role="alert">
      <p className="text-destructive">{failureSaid(error)}</p>
      {detail ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">Technical details</summary>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">
            {detail}
          </pre>
        </details>
      ) : null}
    </div>
  );
}

function KeyFields({
  apiKey,
  busy,
  keyLink,
  label,
  onApiKey,
  onUseSaved,
  savedKey,
  useSaved,
}: {
  apiKey: string;
  busy: boolean;
  keyLink: { keyUrl: string; keyLink: string } | undefined;
  label: string;
  onApiKey: (value: string) => void;
  onUseSaved: (value: boolean) => void;
  savedKey: boolean;
  useSaved: boolean;
}) {
  return (
    <>
      {savedKey ? (
        <Field orientation="horizontal">
          <Checkbox
            checked={useSaved}
            disabled={busy}
            id="ai-connection-saved"
            onCheckedChange={(checked) => onUseSaved(checked === true)}
          />
          <FieldLabel className="font-normal" htmlFor="ai-connection-saved">
            Use the saved key
          </FieldLabel>
        </Field>
      ) : null}
      {useSaved ? null : (
        <Field>
          <FieldLabel htmlFor="ai-connection-key">{label}</FieldLabel>
          <Input
            autoComplete="off"
            disabled={busy}
            id="ai-connection-key"
            onChange={(event) => onApiKey(event.target.value)}
            spellCheck={false}
            type="password"
            value={apiKey}
          />
          {keyLink ? (
            <FieldDescription>
              <a href={keyLink.keyUrl} rel="noreferrer" target="_blank">
                {keyLink.keyLink}
              </a>
            </FieldDescription>
          ) : null}
        </Field>
      )}
    </>
  );
}

/** What approving a sign-in in the browser does, for each provider that signs in that way. */
const SIGN_IN_SAYS: Record<string, string> = {
  anthropic:
    "Anthropic opens in your browser. Approve the request there, then paste the code it shows you.",
  openai:
    "OpenAI opens in your browser. It finishes on its own once you approve.",
  xai: "Authorize OpenBot to use models available to your Grok account.",
  cloudflare:
    "Choose one Cloudflare account in your browser and approve the request. Model calls go through that account's AI Gateway and are billed to its credits.",
  trustedrouter:
    "Sign in or create a TrustedRouter account in your browser. It finishes on its own once you approve.",
};

/**
 * A Claude or ChatGPT plan inside OpenBot Desktop, which takes the provider's redirect: nothing to
 * paste, and the page it lands on loads. The same words where Desktop runs Claude's sign-in itself;
 * a Desktop older than that hands back a code to paste instead, and `SIGN_IN_SAYS` says so.
 */
const NO_PASTE_SAYS: Record<string, string> = {
  anthropic:
    "Anthropic opens in your browser. It finishes on its own once you approve.",
  openai: SIGN_IN_SAYS.openai ?? "",
};

/** ChatGPT's sign-in with a code (`device`): its page asks for the code shown here. */
const CODE_SIGN_IN_SAYS =
  "OpenAI opens in your browser. Enter the code shown here, then approve. It finishes on its own.";

const SIGN_IN_DIDNT_FINISH = "The sign-in didn't finish. Try again.";

/**
 * ChatGPT gave no code for its code sign-in: most often, device code sign-in is off, for the person
 * or, on a work or school account, for their workspace. Both, and a key, which needs neither.
 */
const CHATGPT_NO_CODE = `ChatGPT didn't give OpenBot a code. ${CHATGPT_DEVICE_CODE_OFF}`;

function SignInButton({
  busy,
  chatGptPlan,
  disabled = false,
  onClick,
  primary = false,
  provider,
  retryCode,
}: {
  busy: boolean;
  chatGptPlan: boolean;
  disabled?: boolean;
  onClick: () => void;
  primary?: boolean;
  provider: AiProvider;
  retryCode: boolean;
}) {
  const name = primary
    ? onboardingProviderName(provider)
    : chatGptPlan
      ? "ChatGPT"
      : provider.name;
  return (
    <Button
      disabled={busy || disabled}
      onClick={onClick}
      size={primary ? "default" : "sm"}
      type="button"
      variant={primary ? "default" : "outline"}
    >
      {provider.mark && markFor(provider.mark) ? (
        <HarnessMark
          className={primary ? "size-5" : "size-4"}
          id={provider.mark}
          name={provider.name}
        />
      ) : null}
      {busy
        ? "Starting…"
        : retryCode
          ? "Get a new code"
          : `Sign in with ${name}`}
    </Button>
  );
}

function SignInFields({
  busy,
  chatGptWay,
  code,
  desktopListens,
  failure,
  kept,
  login,
  noPaste,
  onCancel,
  onChatGptWay,
  onCode,
  onFinishCode,
  onSignIn,
  onboarding,
  serverRun,
  provider,
  signedIn,
  waiting,
}: {
  busy: boolean;
  /** How a ChatGPT plan the server runs signs in: a code, or the browser. */
  chatGptWay: ChatGptWay;
  /** Inside OpenBot Desktop, which can take a plan's redirect for the server's sign-in. */
  desktopListens: boolean;
  /** This sign-in finishes through Desktop's listener: no paste box, and no page that won't load. */
  noPaste: boolean;
  code: string;
  failure: Failure | null;
  /** Signed in already: the admin's own sign-in, kept for them, to share as it is. */
  kept: boolean;
  login: AiConnectionLogin;
  onCancel: () => void;
  onChatGptWay: (way: ChatGptWay) => void;
  onCode: (code: string) => void;
  /** Send `text` when it came straight from a paste, or what is in the box. */
  onFinishCode: (text?: string) => void;
  /** Start the sign-in, or start it again: for ChatGPT, in the way chosen. */
  onSignIn: () => void;
  onboarding: boolean;
  /** The server runs the sign-in (a person's own AI, or an admin's shared one), not Desktop. */
  serverRun: boolean;
  provider: AiProvider;
  signedIn: boolean;
  waiting: Waiting | null;
}) {
  /*
   * ChatGPT's plan where the server runs it has two ways in. First, a code to enter at ChatGPT
   * (`chatGptCode`), which never shows a page that won't load but needs device code sign-in turned
   * on in ChatGPT: the setting and its link come first. The other way, the browser sign-in
   * (`chatGptInBrowser`), lands on a page that can't load, whose address the person brings back:
   * its own steps first, and its own paste box. A sign-in under way keeps the way it started with.
   * Inside OpenBot Desktop the browser sign-in comes first and is neither: Desktop takes its last
   * page, so it loads and nothing is pasted (`noPaste`).
   */
  const chatGptServer =
    serverRun && provider.id === "openai" && login === "plan";
  const chatGptInBrowser =
    chatGptServer &&
    (waiting ? waiting.method !== "device" : chatGptWay === "browser");
  const chatGptCode = chatGptServer && !chatGptInBrowser;
  if (kept)
    return (
      <p className="flex items-center gap-2 text-sm">
        <IconCircleCheckFilled className="size-4 shrink-0 text-success" />
        You're signed in with your {signInWords(provider.id, login)}.
      </p>
    );
  return (
    <div className={onboarding ? "flex flex-col gap-4" : "flex flex-col gap-3"}>
      {chatGptInBrowser ? (
        signedIn ? null : noPaste ? (
          <p className="text-muted-foreground text-sm">
            {NO_PASTE_SAYS.openai}
          </p>
        ) : waiting ? (
          <p className="text-muted-foreground text-sm">
            Approve the request in OpenAI's tab. When it says “
            {CHATGPT_DEAD_PAGE}”, copy its address and paste it below.
          </p>
        ) : (
          <ChatGptSteps />
        )
      ) : chatGptCode ? (
        signedIn ? null : waiting ? (
          <p className="text-muted-foreground text-sm">{CODE_SIGN_IN_SAYS}</p>
        ) : (
          <ChatGptCodeSteps />
        )
      ) : (
        <p className="text-muted-foreground text-sm">
          {waiting?.method === "device"
            ? CODE_SIGN_IN_SAYS
            : noPaste
              ? NO_PASTE_SAYS[provider.id]
              : provider.id === "anthropic" && !serverRun && !waiting?.codeBack
                ? NO_PASTE_SAYS.anthropic
                : SIGN_IN_SAYS[provider.id]}
        </p>
      )}
      {signedIn ? (
        <p className="flex items-center gap-2 text-sm">
          <IconCircleCheckFilled className="size-4 text-success" />
          Signed in to {provider.name}.
        </p>
      ) : waiting ? (
        <div className="flex flex-col gap-3">
          {/* The code to enter on the provider's page, with a button that copies it to paste there. */}
          {/*
           * Big, so it reads at a glance beside OpenAI's page, which asks for it in Codex's words.
           * FOUND IN USE (12 Dec 2026): the code sat in a line of small text, and a person on
           * OpenAI's "grant access to Codex CLI" page didn't know what to type.
           */}
          {waiting.code ? (
            <fieldset
              aria-labelledby="ai-sign-in-code-label"
              className="flex min-w-0 flex-col gap-1.5"
            >
              <p
                className="text-muted-foreground text-xs"
                id="ai-sign-in-code-label"
              >
                Your code
              </p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span
                  className="select-all rounded-md bg-muted px-3 py-1.5 font-mono font-semibold text-2xl tracking-wider"
                  data-sign-in-code
                >
                  {waiting.code}
                </span>
                <CopyButton
                  key={waiting.code}
                  label="Copy the code"
                  text={waiting.code}
                />
              </div>
              {waiting.method === "device" && provider.id === "openai" ? (
                <p className="text-sm">
                  {OUTSIDE_STEPS.chatgptDeviceCodePage.says}
                </p>
              ) : null}
            </fieldset>
          ) : null}
          <p className="text-muted-foreground text-sm">
            Didn't open?{" "}
            <a
              className="text-foreground underline underline-offset-4"
              href={waiting.url}
              rel="noreferrer"
              target="_blank"
            >
              Open the sign-in page
              <IconExternalLink className="ml-0.5 inline size-3.5" />
            </a>
          </p>
          {waiting.codeBack && chatGptInBrowser ? (
            <ChatGptPaste
              busy={busy}
              code={code}
              failure={failure}
              onCode={onCode}
              onFinish={onFinishCode}
            />
          ) : waiting.codeBack ? (
            <Field>
              <FieldLabel htmlFor="ai-connection-code">
                Code from your browser
              </FieldLabel>
              <div className="flex gap-2">
                <Input
                  autoComplete="off"
                  id="ai-connection-code"
                  onChange={(event) => onCode(event.target.value)}
                  spellCheck={false}
                  value={code}
                />
                <Button
                  disabled={busy || code.trim().length === 0}
                  onClick={() => onFinishCode()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {busy ? "Checking…" : "Finish"}
                </Button>
              </div>
            </Field>
          ) : (
            <p className="text-muted-foreground text-sm">
              Waiting for you to approve it in your browser…
            </p>
          )}
          {/*
           * With the setting off, OpenAI takes the code and says so only on its own page, in Codex's
           * words, and the code can't be used after. Said here first, with a new code one press away.
           */}
          {chatGptCode ? <ChatGptCodeRefused onNewCode={onSignIn} /> : null}
          <div className="flex flex-wrap items-center gap-2">
            {/* Its words line up with the lines above; the ghost button's padding hangs outside. */}
            <Button
              className="-ml-2.5"
              onClick={onCancel}
              size="sm"
              type="button"
              variant="ghost"
            >
              Cancel sign-in
            </Button>
          </div>
        </div>
      ) : null}
      {/* A sign-in that failed or expired: why, just above the button that starts it again. */}
      {failure && !waiting && !signedIn ? (
        <div className="flex flex-col gap-1 text-sm">
          <p className="text-destructive" role="alert">
            {failureSaid(failure)}
          </p>
          {/* A code that didn't work: the setting it needs is the likeliest reason. */}
          {chatGptCode ? (
            <p>
              <ChatGptSettingsLink />
            </p>
          ) : null}
        </div>
      ) : null}
      {signedIn || waiting || onboarding ? null : (
        <div>
          <SignInButton
            busy={busy}
            chatGptPlan={chatGptServer}
            onClick={onSignIn}
            provider={provider}
            retryCode={chatGptCode && Boolean(failure)}
          />
        </div>
      )}
      {/* ChatGPT's other way in, below the one chosen, before a sign-in starts. */}
      {signedIn || waiting || !chatGptServer ? null : (
        <div className="flex flex-col items-start gap-1.5 border-border border-t pt-4">
          <p className="text-pretty text-muted-foreground text-sm leading-relaxed">
            {desktopListens
              ? chatGptWay === "code"
                ? "Your browser can sign in instead. It finishes on its own once you approve."
                : "You can also sign in with a code. It needs device code sign-in turned on in ChatGPT."
              : chatGptWay === "code"
                ? "Can't turn on device code sign-in? Your browser can sign in instead. Its last page won't load, and you paste that page's address here."
                : "A code never shows a page that won't load. It needs device code sign-in turned on in ChatGPT."}
          </p>
          {/* Its words line up with the lines above; the ghost button's padding hangs outside. */}
          <Button
            className="-ml-2.5"
            disabled={busy}
            onClick={() =>
              onChatGptWay(chatGptWay === "code" ? "browser" : "code")
            }
            size="sm"
            type="button"
            variant="ghost"
          >
            {chatGptWay === "code"
              ? desktopListens
                ? "Sign in with your browser instead"
                : "Copy an address instead"
              : "Sign in with a code instead"}
          </Button>
        </div>
      )}
      {/* A code the server refused while the sign-in waits on; ChatGPT's paste box says it itself. */}
      {failure && waiting && !chatGptInBrowser ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * At the top of the organization's chooser, for an admin whose own AI is a plan or a sign-in the
 * server keeps for them: share it as it is, in one press, with what that does said first.
 */
function ShareMine({
  busy,
  login,
  onShare,
  provider,
}: {
  busy: boolean;
  login: AiConnectionLogin;
  onShare: () => void;
  provider: AiProvider | undefined;
}) {
  if (!provider) return null;
  const words = signInWords(provider.id, login);
  return (
    <Item size="sm" variant="muted">
      <ProviderTile provider={provider} />
      <ItemContent>
        <ItemTitle>Your {words}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {shareNote(provider.id, login)}
        </ItemDescription>
      </ItemContent>
      <ItemFooter className="pl-11">
        <Button disabled={busy} onClick={onShare} size="sm" type="button">
          {busy
            ? `Checking with ${provider.name}…`
            : `Use my ${words} for everyone`}
        </Button>
      </ItemFooter>
    </Item>
  );
}

/** The connection now in use, as a row with a tick. */
export function ConnectedRow({
  connection,
  owner = "you",
  plain = false,
  ready = true,
}: {
  connection: DescribedConnection;
  owner?: AiConnectionOwner;
  plain?: boolean;
  ready?: boolean;
}) {
  // Who is reading, only to say "your" of a sign-in they shared themselves.
  const viewer = useQuery({
    ...currentUserQueryOptions(),
    enabled: Boolean(connection.sharedSignIn),
  }).data;
  const described = describeConnection(connection, owner, viewer?.id);
  return (
    <Item role="status" size="sm" variant="muted">
      <ProviderTile
        plain={plain}
        provider={providerById(connection.provider)}
      />
      <ItemContent>
        <ItemTitle>{described?.provider}</ItemTitle>
        <ItemDescription>{described?.summary}</ItemDescription>
      </ItemContent>
      <ItemActions>
        {ready ? (
          <IconCircleCheckFilled
            aria-label="Connected"
            className="size-5 text-success"
            role="img"
          />
        ) : (
          <IconAlertTriangleFilled
            aria-label="Needs attention"
            className="size-5 text-destructive"
            role="img"
          />
        )}
      </ItemActions>
    </Item>
  );
}

/** A dialog's last step: what is connected now, and Done. */
export function Connected({
  connection,
  desktopProblem,
  onClose,
  owner = "you",
  added = false,
}: {
  connection: DescribedConnection;
  desktopProblem: string | null;
  onClose: () => void;
  owner?: AiConnectionOwner;
  /** Connected beside the others, not as the default: it runs when one of its models is picked. */
  added?: boolean;
}) {
  const described = describeConnection(connection);
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Connected to {described?.provider ?? "your AI"}
        </DialogTitle>
        <DialogDescription>
          {added
            ? "Pick one of its models in a conversation to use it. The AI connected before stays the default."
            : owner === "organization"
              ? "Bots use it for anyone in your organization who hasn't connected their own AI."
              : "Your next message runs on it. Anything already running finishes on the connection it started with."}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="mt-4 flex flex-col gap-3 text-sm">
        <ConnectedRow connection={connection} owner={owner} />
        {desktopProblem ? (
          <p className="text-destructive" role="alert">
            {desktopProblem}
          </p>
        ) : null}
      </DialogBody>
      <DialogFooter className="mt-4">
        <Button onClick={onClose} size="sm">
          Done
        </Button>
      </DialogFooter>
    </>
  );
}
