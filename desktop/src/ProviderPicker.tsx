import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  addressIn,
  bedrockRegionOf,
  ENDPOINT_PRESETS,
  PROVIDERS_SHOWN_FIRST,
  shownFirst,
} from "../../shared/ai-providers";
import { EndpointMark } from "./EndpointMark";
import { ExternalLink, openInBrowser } from "./ExternalLink";
import { isHttpEndpointUrl } from "./http-endpoint-url";
import { IconEye, IconEyeOff } from "./icons";
import { ButtonMark, Mark } from "./Mark";
import { NoMark } from "./NoMark";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import { Sections, SetupRail } from "./Sections";
import { type Progress, SetupProgress, StatusLine } from "./SetupProgress";

export type Login = "plan" | "api-key" | "endpoint" | "oauth";

/** How long "✓ Signed in" shows before the screen moves on by itself. */
export const CONFIRMED_FOR_MS = 1000;

export type Provider = {
  id: string;
  name: string;
  summary: string;
  logins: Login[];
  mark: string | null;
  caution: { says: string; reads_more_at: string } | null;
};

/** What the flow carries forward once this screen is done. */
/** The sentence `preparation::require` refuses a sign-in or start with when Install must run again. */
export const INSTALL_REQUIRED =
  "Finish installing OpenBot's local software before signing in or starting. Return to Install and try again.";

export type ModelChoice = {
  provider: string;
  login: Login;
  apiKey?: string;
  /** Minted by signing in, never typed. Only a plan has one. */
  token?: string;
  /** Explicit intent to try a saved value; only Start checks whether it is available. */
  saved?: boolean;
  baseUrl?: string;
  containerBaseUrl?: string;
  model?: string;
};

export type SavedConfiguration = {
  /** The host of a compatible endpoint last set in OpenBot's Settings, which the server keeps. */
  keptEndpointHost?: string;
  model?:
    | "open-ai-api-key"
    | "anthropic-api-key"
    | "claude-plan"
    | "chat-gpt-plan"
    | "compatible-endpoint"
    | "google-oauth"
    | "xai-oauth"
    | "cloudflare-oauth"
    | null;
  intelligenceApiKey?: boolean | null;
  modelApiKeys?: Partial<
    Record<"openai" | "anthropic" | "compatible", boolean | null>
  >;
  /** A ChatGPT sign-in an earlier version saved, which has to be done again. */
  chatgptSignInChanged?: boolean;
  modelSessions?: Partial<
    Record<
      "openai" | "anthropic" | "google" | "xai" | "cloudflare",
      boolean | null
    >
  >;
};

export type HeldConfiguration = {
  INTELLIGENCE_API_KEY?: string;
  INTELLIGENCE_API_URL?: string;
  INTELLIGENCE_GATEWAY_WS_URL?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  OPENAI_BASE_URL?: string;
  OPENAI_CONTAINER_BASE_URL?: string;
  BOT_MODEL?: string;
  saved?: SavedConfiguration;
};

/** Whether a provider's row is one of those behind Show more. */
function shownAfterMore(provider: string | null): boolean {
  return (
    provider !== null &&
    !(PROVIDERS_SHOWN_FIRST as readonly string[]).includes(provider)
  );
}

/** What approving in the browser does, for each provider that signs in that way. */
const oauthExplanation: Record<string, string> = {
  xai: "Authorize OpenBot to use models available to your Grok account.",
  cloudflare:
    "Choose one Cloudflare account in your browser and approve the request. Model calls go through that account's AI Gateway and are billed to its credits.",
  trustedrouter:
    "Sign in or create a TrustedRouter account in your browser and approve access. OpenBot receives an API key and keeps it on this computer.",
};

/** Stop a plan's sign-in still waiting for the browser: Claude's, or ChatGPT's. */
function cancelPlanSignIn(provider: string) {
  const claude = provider === "anthropic";
  invoke(claude ? "cancel_claude_sign_in" : "cancel_chatgpt_sign_in").catch(
    () => {
      console.error(
        `OpenBot could not stop the ${claude ? "Claude" : "ChatGPT"} sign-in.`,
      );
    },
  );
}

/**
 * The model a sign-in row starts with where the provider has no endpoint preset to take it from.
 * Cloudflare's AI Gateway names a model by who serves it (`provider/model`), and this is the one
 * new Bots run on (shared/model-providers.json).
 */
const signInModels: Record<string, string> = {
  cloudflare: "openai/gpt-5.5",
};

function endpointIdentity(baseUrl: string | undefined): string {
  if (!baseUrl) return "";
  try {
    return new URL(baseUrl.trim()).href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/**
 * The named row an address was made from. A LiteLLM proxy's address is the person's own, so it, and
 * any other address, comes back on the OpenAI-compatible endpoint's row.
 */
function endpointProvider(baseUrl: string | undefined): string {
  // Amazon Bedrock's address is one per AWS Region: any region's comes back on its row.
  if (bedrockRegionOf(baseUrl)) return "bedrock";
  return (
    Object.entries(ENDPOINT_PRESETS).find(
      ([, preset]) =>
        !preset.ownAddress &&
        endpointIdentity(preset.baseUrl) === endpointIdentity(baseUrl),
    )?.[0] ?? "openai-compatible"
  );
}

export function recordedModel(held: HeldConfiguration): ModelChoice | null {
  switch (held.saved?.model) {
    case "open-ai-api-key":
      return { provider: "openai", login: "api-key", saved: true };
    case "anthropic-api-key":
      return { provider: "anthropic", login: "api-key", saved: true };
    case "claude-plan":
      return { provider: "anthropic", login: "plan", saved: true };
    case "chat-gpt-plan":
      return {
        provider: "openai",
        login: "plan",
        saved: held.saved.chatgptSignInChanged !== true,
      };
    case "xai-oauth":
    case "cloudflare-oauth":
      return {
        provider: held.saved.model.replace(/-oauth$/, ""),
        login: "oauth",
        saved: true,
        model: held.BOT_MODEL,
      };
    // A Google sign-in saved before Gemini took an API key only: nothing to resume. The screen
    // says so and asks for a key instead (`googleSignInEnded`).
    case "google-oauth":
      return null;
    case "compatible-endpoint":
      return {
        provider: "openai-compatible",
        login: "endpoint",
        baseUrl: held.OPENAI_BASE_URL,
        containerBaseUrl: held.OPENAI_CONTAINER_BASE_URL,
        model: held.BOT_MODEL,
        saved: held.saved.modelApiKeys?.compatible === true,
      };
    default:
      return null;
  }
}

/**
 * Connect a model.
 *
 * Plans remain the default wherever supported. Google and xAI use the same endpoint credential
 * route as custom models, while their named rows supply the address for the user.
 */
export function ProviderPicker({
  chosen,
  held,
  root,
  onChoose,
  onInstallRequired,
  onBack,
  revealKey = false,
  connectionFailed = false,
  returning = false,
  busy: starting = false,
  status,
  background,
  failure: setupFailure,
  onProviderChange,
}: {
  chosen: ModelChoice | null;
  /**
   * Credentials a previous run already wrote, by environment name.
   *
   * Used to fill the key field for whichever provider is chosen, so somebody who has set this up
   * before is not sent to find a key they already produced. Their own file, on their own machine.
   */
  held: HeldConfiguration;
  root: string;
  onChoose: (choice: ModelChoice) => void;
  /**
   * A plan sign-in was refused because the installation no longer matches. The window goes back
   * to Install, and the choice made here comes back with the person afterwards.
   */
  onInstallRequired?: (problem: Problem, choice: ModelChoice) => void;
  /** Without it there is no Back, as while local Intelligence sets up behind this screen. */
  onBack?: () => void;
  /**
   * Back from a Start that failed on this connection, as when its saved key was refused: the key
   * field is brought into view and focused. Below the fold of the 1000x633 Mac window, an
   * endpoint's key field looked absent.
   */
  revealKey?: boolean;
  /**
   * That Start failed on this AI connection: refused by the provider, or its saved credential
   * couldn't be read, which the window can't tell apart. Said in OpenBot's own neutral words, never
   * the provider's answer, which can hold part of the key.
   */
  connectionFailed?: boolean;
  returning?: boolean;
  busy?: boolean;
  /** One line about work running behind this screen. */
  status?: ReactNode;
  /** What runs behind this step, at the sidebar's foot: the background install. */
  background?: ReactNode;
  /** A failure from setup itself (a Start that sent the window back here), shown in this card. */
  failure?: ReactNode;
  /**
   * The person chose another provider, or went back to the list. Any failure from setup belongs to
   * the provider tried before, so the caller drops it, as this screen drops its own.
   */
  onProviderChange?: () => void;
}) {
  const initialChoice = chosen ?? recordedModel(held);
  /*
   * The connection saved last is a Google sign-in, which Gemini no longer takes: the screen says so
   * above the list, with one button that opens Google Gemini's API key.
   */
  const googleSignInEnded =
    chosen === null && held.saved?.model === "google-oauth";
  const [reuse, setReuse] = useState(
    initialChoice?.saved
      ? { provider: initialChoice.provider, login: initialChoice.login }
      : null,
  );
  const [rows, setRows] = useState<Provider[]>([]);
  const initialOpen =
    initialChoice?.provider === "openai-compatible"
      ? endpointProvider(initialChoice.baseUrl)
      : (initialChoice?.provider ?? null);
  const [open, setOpen] = useState<string | null>(initialOpen);
  // The carried connection that failed is the one this screen opened on; its notice says
  // nothing about any other provider the person opens instead.
  const [failedRow] = useState(initialOpen);
  /*
   * The rows after the first six show once Show more is pressed, and from the start where the row
   * to open is one of them, so nothing the person chose before is behind it.
   */
  const [showMore, setShowMore] = useState(() => shownAfterMore(initialOpen));
  /*
   * Show more was just pressed: the rows it reveals come into view, down to Show less under them.
   * Below the fold of a short window they appeared out of sight, and the press seemed to do
   * nothing. Where the rows and Show less don't fit together, the first row revealed stays in view.
   */
  const revealMore = useRef(false);
  useEffect(() => {
    if (!showMore || !revealMore.current) return;
    revealMore.current = false;
    const revealed = document.getElementById("more-providers");
    const body = revealed?.closest<HTMLElement>(".setup-body");
    if (!revealed || !body) return;
    revealed.parentElement
      ?.querySelector(".show-more-providers")
      ?.scrollIntoView?.({ block: "nearest" });
    const above =
      body.getBoundingClientRect().top - revealed.getBoundingClientRect().top;
    if (above > 0) body.scrollTop -= above;
  }, [showMore]);
  const [login, setLogin] = useState<Login | null>(
    initialChoice?.login ?? null,
  );
  const [apiKey, setApiKey] = useState(initialChoice?.apiKey ?? "");
  const [baseUrl, setBaseUrl] = useState(initialChoice?.baseUrl ?? "");
  const [containerBaseUrl, setContainerBaseUrl] = useState(
    initialChoice?.containerBaseUrl ?? "",
  );
  const [model, setModel] = useState(initialChoice?.model ?? "");
  const [reuseEndpointKey, setReuseEndpointKey] = useState(
    initialChoice?.provider === "openai-compatible" &&
      initialChoice.saved === true,
  );
  /*
   * The sign-in, mid-flight.
   *
   * `url` present means the browser has been sent somewhere and the sign-in waits for it to come
   * back. Kept here rather than in the Rust side's head because the screen has to show the link: an
   * open that silently did nothing leaves somebody waiting with no idea where to approve.
   */
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const [tokens, setTokens] = useState<Record<string, string>>(
    initialChoice?.provider && initialChoice.token
      ? { [initialChoice.provider]: initialChoice.token }
      : {},
  );
  const [busy, setBusy] = useState(false);
  /*
   * What the sign-in is doing, while it is doing it.
   *
   * Local software is already installed before this screen. A plan sign-in starts its prepared
   * container, and progress explains what is happening while its browser session opens.
   */
  const [progress, setProgress] = useState<string | null>(null);
  /*
   * The download a plan sign-in starts with, while it runs: its image, which Install downloads only
   * for an installation already on that plan. Shown as Install shows a download.
   */
  const [download, setDownload] = useState<Progress | null>(null);
  // A problem, not a string: a sign-in failure carries the container's own output, and
  // stringifying it printed "[object Object]" where the diagnosis should have been.
  const [failure, setFailure] = useState<Problem | null>(null);
  const providerPickerRef = useRef<HTMLFieldSetElement>(null);
  const setupBodyRef = useRef<HTMLDivElement>(null);
  const restoreProviderFocus = useRef<string | null>(null);
  useEffect(() => {
    // A new authentication form starts at its beginning, regardless of catalogue scroll.
    if (open !== null && setupBodyRef.current)
      setupBodyRef.current.scrollTop = 0;
    if (!restoreProviderFocus.current) return;
    const provider = open ?? restoreProviderFocus.current;
    restoreProviderFocus.current = null;
    // The fieldset remounts when moving between the catalogue and anchored selection.
    // Returning clears the selection, so find the previous provider by value, not :checked.
    const input = Array.from(
      providerPickerRef.current?.querySelectorAll<HTMLInputElement>(
        'input[name="provider"]',
      ) ?? [],
    ).find((input) => input.value === provider);
    input?.focus({ preventScroll: open !== null });
    // The hidden radio is only one pixel tall; reveal its whole visible label as well.
    if (open === null)
      input?.closest(".tile")?.scrollIntoView({ block: "nearest" });
  }, [open]);
  // Once, when the open row's key field is first drawn (the rows load after the screen does).
  const keyRevealed = useRef(!revealKey);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs again as the rows and the way in arrive.
  useEffect(() => {
    if (keyRevealed.current) return;
    const field = document.querySelector<HTMLInputElement>("#key, #ekey");
    if (!field) return;
    keyRevealed.current = true;
    field.scrollIntoView?.({ block: "center" });
    field.focus({ preventScroll: true });
  }, [rows, open, login]);
  const openRef = useRef(open);
  const signInRunRef = useRef(0);
  // A sign-in that just finished on this screen moves on by itself once the screen is ready.
  const continueAfterSignIn = useRef(false);
  const oauthAttempt = useRef<string | null>(null);
  /*
   * The plan sign-in still waiting for the browser, if any: its run and which plan.
   *
   * Leaving it stops it. Left running, its tab could still finish: the browser said "You're signed
   * in" while this screen had moved on and dropped the result.
   */
  const planRun = useRef<{ run: number; provider: string } | null>(null);
  const [oauthCode, setOauthCode] = useState<string | null>(null);
  const [oauthSignedIn, setOauthSignedIn] = useState<string | null>(
    initialChoice?.login === "oauth" && initialChoice.saved
      ? initialChoice.provider
      : null,
  );

  function stopPlanSignIn() {
    const waiting = planRun.current;
    if (waiting === null) return;
    planRun.current = null;
    cancelPlanSignIn(waiting.provider);
  }

  async function cancelOAuth() {
    signInRunRef.current += 1;
    const attemptId = oauthAttempt.current;
    oauthAttempt.current = null;
    setBusy(false);
    setSignInUrl(null);
    setOauthCode(null);
    if (attemptId) {
      try {
        await invoke("cancel_model_oauth", { attemptId });
      } catch (error) {
        setFailure(asProblem(error));
      }
    }
  }

  async function beginOAuth() {
    if (!row) return;
    const providerId = row.id;
    const run = ++signInRunRef.current;
    const current = () =>
      signInRunRef.current === run && openRef.current === providerId;
    setBusy(true);
    setFailure(null);
    setOauthSignedIn(null);
    try {
      const authorization = await invoke<{
        attemptId: string;
        url: string;
        userCode: string | null;
      }>("begin_model_oauth", { root: root.trim(), provider: providerId });
      if (!current()) {
        await invoke("cancel_model_oauth", {
          attemptId: authorization.attemptId,
        });
        return;
      }
      oauthAttempt.current = authorization.attemptId;
      setSignInUrl(authorization.url);
      setOauthCode(authorization.userCode);
      try {
        await openInBrowser(authorization.url);
      } catch (error) {
        if (current()) setFailure(asProblem(error));
      }
      // Nothing for a session the native side keeps for itself (xAI); the minted API key for a
      // sign-in that produces one (TrustedRouter), held here the way a plan's token is and never shown.
      const minted = await invoke<string | null>("finish_model_oauth", {
        attemptId: authorization.attemptId,
      });
      if (current()) {
        if (providerId === "trustedrouter" && !minted) {
          throw new Error(
            "TrustedRouter sign-in did not return an API key. Try signing in again.",
          );
        }
        continueAfterSignIn.current = true;
        if (minted)
          setTokens((previous) => ({ ...previous, [providerId]: minted }));
        setOauthSignedIn(providerId);
        setSignInUrl(null);
        setOauthCode(null);
        setFailure(null);
      }
    } catch (error) {
      if (current()) {
        setFailure(asProblem(error));
        setSignInUrl(null);
        setOauthCode(null);
      }
    } finally {
      if (current()) {
        oauthAttempt.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(
    () => () => {
      signInRunRef.current += 1;
      const waiting = planRun.current;
      if (waiting !== null) {
        planRun.current = null;
        cancelPlanSignIn(waiting.provider);
      }
      const attemptId = oauthAttempt.current;
      if (attemptId) {
        invoke("cancel_model_oauth", { attemptId }).catch(() => {
          console.error(
            "OpenBot could not cancel the pending provider sign-in.",
          );
        });
      }
    },
    [],
  );

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  /*
   * Both plans finish on their own: the browser comes back to this computer once the person
   * approves, Claude's to Desktop's own listener and ChatGPT's to its login's. So the screen shows
   * only a wait, with the link in case the browser didn't open. Nothing is typed here.
   */
  async function beginSignIn() {
    if (!row) return;
    const providerId = row.id;
    const run = signInRunRef.current + 1;
    signInRunRef.current = run;
    const stillCurrent = () =>
      signInRunRef.current === run && openRef.current === providerId;
    setReuse(null);
    setBusy(true);
    setFailure(null);
    setProgress(null);
    setDownload(null);
    try {
      const claude = providerId === "anthropic";
      planRun.current = { run, provider: providerId };
      const nextSignInUrl = await invoke<string>(
        claude ? "begin_claude_sign_in" : "begin_chatgpt_sign_in",
        { root: root.trim() },
      );
      if (!stillCurrent()) return;
      setSignInUrl(nextSignInUrl);
      // Held, not shown. It goes on to `start_stack` the same way a typed key does.
      const nextToken = await invoke<string>(
        claude ? "finish_claude_sign_in" : "finish_chatgpt_sign_in",
      );
      if (stillCurrent()) {
        continueAfterSignIn.current = true;
        setTokens((previous) => ({ ...previous, [providerId]: nextToken }));
        setSignInUrl(null);
      }
    } catch (error) {
      if (stillCurrent()) {
        const problem = asProblem(error);
        if (onInstallRequired && problem.said === INSTALL_REQUIRED) {
          onInstallRequired(problem, { provider: providerId, login: "plan" });
          return;
        }
        setFailure(problem);
        setSignInUrl(null);
      }
    } finally {
      if (planRun.current?.run === run) planRun.current = null;
      if (stillCurrent()) {
        setBusy(false);
        setProgress(null);
        setDownload(null);
      }
    }
  }

  // With the installation's folder, so Desktop can ask the OpenBot running there which sign-ins it
  // serves: a sign-in it doesn't serve is not among the rows.
  useEffect(() => {
    invoke<Provider[]>("providers", { root: root.trim() })
      .then(setRows)
      .catch(() => undefined);
  }, [root]);

  // The same event the setup screen's step list is built from. Only the newest line is kept: this
  // is one sentence under a button, not a second copy of that list.
  useEffect(() => {
    const stop = listen<Progress>("setup:progress", (event) => {
      const row = event.payload;
      setProgress(row.detail);
      setDownload(
        row.step === "images" && row.running && row.downloads ? row : null,
      );
    });
    return () => {
      stop.then((off) => off());
    };
  }, []);

  const row = rows.find((r) => r.id === open) ?? null;
  const googleRow = rows.find((r) => r.id === "google");
  const preset = row ? ENDPOINT_PRESETS[row.id] : undefined;
  /*
   * A named provider at its own address (Google Gemini, xAI, OpenRouter, TrustedRouter, Privatemode
   * AI) asks for its key alone. One at an address of the person's own (a LiteLLM proxy) asks for the
   * address, the model and, if it needs one, a key, as the OpenAI-compatible row does.
   */
  const fixedPreset = preset && !preset.ownAddress ? preset : undefined;
  const token = row ? (tokens[row.id] ?? "") : "";
  const savedPlan =
    row?.id === "openai" || row?.id === "anthropic"
      ? held.saved?.modelSessions?.[row.id] === true ||
        (reuse?.provider === row.id && reuse.login === "plan")
      : false;
  const savedApiKey =
    row?.id === "openai" || row?.id === "anthropic"
      ? held.saved?.modelApiKeys?.[row.id] === true ||
        (reuse?.provider === row.id && reuse.login === "api-key")
      : false;
  const savedEndpointKey =
    login === "endpoint" &&
    reuseEndpointKey &&
    held.saved?.modelApiKeys?.compatible === true &&
    baseUrl.trim() === held.OPENAI_BASE_URL?.trim();
  /*
   * The endpoint last set in OpenBot's Settings, which only the server holds: its address and key
   * never reach this window, and Desktop's own earlier one is never offered in its place. Continue
   * with the address left empty resumes it; an address typed here is a new endpoint.
   */
  const keptEndpointHost = held.saved?.keptEndpointHost;
  const keptEndpoint =
    login === "endpoint" &&
    !fixedPreset &&
    reuseEndpointKey &&
    Boolean(keptEndpointHost) &&
    held.saved?.modelApiKeys?.compatible === true &&
    baseUrl.trim() === "" &&
    apiKey.trim() === "";
  const containerBaseUrlIsValid =
    containerBaseUrl.trim().length === 0 || isHttpEndpointUrl(containerBaseUrl);
  /*
   * A named provider's key asks for no model (Google Gemini, xAI, OpenRouter, TrustedRouter,
   * Privatemode AI): the server reads the provider's listing at its address, and the conversation's
   * picker offers every model in it. The model saved is the one this machine already runs on for
   * that provider, so a new key changes nothing else, or otherwise the preset's. Only an endpoint of
   * the person's own, a LiteLLM proxy's included, asks for a model by name.
   */
  const endpointModel =
    login === "endpoint" && fixedPreset
      ? model.trim() || fixedPreset.model
      : model.trim();

  // What "done" means differs by the way in, and each is checked before Continue lights up rather
  // than after a run fails with something unreadable.
  const ready =
    (login === "oauth" &&
      oauthSignedIn === row?.id &&
      model.trim().length > 0) ||
    (login === "plan" && (token.trim().length > 0 || savedPlan)) ||
    (login === "api-key" && (apiKey.trim().length > 0 || savedApiKey)) ||
    /*
     * An endpoint needs an address and a model. NOT A KEY: this row's own summary names
     * Ollama and vLLM, and neither has one, so requiring a key refused the two examples the screen
     * offers. The Rust side already treats it as optional and writes `OPENAI_API_KEY` only when it
     * is given.
     */
    (login === "endpoint" &&
      (isHttpEndpointUrl(baseUrl) || keptEndpoint) &&
      containerBaseUrlIsValid &&
      endpointModel.length > 0 &&
      (!fixedPreset || apiKey.trim().length > 0 || savedEndpointKey));

  function continueWithChoice() {
    if (!row || !login || !ready) return;
    const trimmedApiKey = apiKey.trim();
    const trimmedToken = token.trim();
    const trimmedBaseUrl = baseUrl.trim();
    const trimmedModel = login === "endpoint" ? endpointModel : model.trim();
    const trimmedContainerBaseUrl = containerBaseUrl.trim();
    /*
     * A sign-in that minted an API key for a named endpoint (TrustedRouter) is that endpoint's
     * key, and it goes on exactly as a typed one does: the same address, the same model, the same
     * credential shape. Nothing after this screen has to know how the key was obtained.
     */
    if (login === "oauth" && trimmedToken && preset) {
      onChoose({
        provider: "openai-compatible",
        login: "endpoint",
        apiKey: trimmedToken,
        baseUrl: preset.baseUrl,
        ...(trimmedModel ? { model: trimmedModel } : {}),
      });
      return;
    }
    onChoose({
      provider: login === "endpoint" ? "openai-compatible" : row.id,
      login,
      ...((login === "api-key" || login === "endpoint") && trimmedApiKey
        ? { apiKey: trimmedApiKey }
        : {}),
      ...(login === "plan" && trimmedToken ? { token: trimmedToken } : {}),
      ...(login === "oauth" ? { saved: true } : {}),
      ...((login === "plan" && !trimmedToken && savedPlan) ||
      (login === "api-key" && !trimmedApiKey && savedApiKey) ||
      (login === "endpoint" && !trimmedApiKey && savedEndpointKey) ||
      keptEndpoint
        ? { saved: true }
        : {}),
      ...(login !== "oauth" && trimmedBaseUrl
        ? { baseUrl: trimmedBaseUrl }
        : {}),
      ...(login !== "oauth" && trimmedContainerBaseUrl
        ? { containerBaseUrl: trimmedContainerBaseUrl }
        : {}),
      ...(trimmedModel ? { model: trimmedModel } : {}),
    });
  }
  /*
   * Signed in, so on to the next step: the sign-in was the thing this screen was waiting for, and
   * a Continue after "Signed in" is a click that only confirms what just happened. A sign-in that
   * leaves something else to fill in (an OAuth row's model) waits for Continue as before.
   *
   * Not at once, though: a tick beside "Signed in" for a second first, so the screen says it worked
   * before it changes. Choosing another row in that second cancels the move.
   */
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const continueLatest = useRef(continueWithChoice);
  continueLatest.current = continueWithChoice;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when readiness or a sign-in changes.
  useEffect(() => {
    if (!continueAfterSignIn.current || busy) return;
    // Used up on the first look after the sign-in either way, so a field filled in later never
    // moves the screen on from under somebody still typing.
    continueAfterSignIn.current = false;
    if (ready && !starting && row) setConfirmed(row.id);
  }, [ready, busy, starting, tokens, oauthSignedIn]);
  useEffect(() => {
    if (!confirmed) return;
    if (confirmed !== open) {
      setConfirmed(null);
      return;
    }
    const timer = setTimeout(() => {
      setConfirmed(null);
      continueLatest.current();
    }, CONFIRMED_FOR_MS);
    return () => clearTimeout(timer);
  }, [confirmed, open]);

  /** Back to every provider: the chosen one's sign-in, if any, stops. */
  function chooseAnother() {
    restoreProviderFocus.current = open;
    // The row going back to the list stays in it, to be focused, though it is one after Show more.
    if (shownAfterMore(open)) setShowMore(true);
    if (oauthAttempt.current) void cancelOAuth();
    stopPlanSignIn();
    signInRunRef.current += 1;
    setOpen(null);
    setFailure(null);
    onProviderChange?.();
    setSignInUrl(null);
    setBusy(false);
    setProgress(null);
    setDownload(null);
    setLogin(null);
  }
  const chooseAnotherLatest = useRef(chooseAnother);
  chooseAnotherLatest.current = chooseAnother;
  // Escape goes back too, except while typing, where it would throw away a half-typed key.
  const anyChosen = row !== null;
  useEffect(() => {
    if (!anyChosen) return;
    const onKey = (event: KeyboardEvent) => {
      const typing =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement;
      if (event.key === "Escape" && !typing) chooseAnotherLatest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anyChosen]);

  /** Open one provider's row, as choosing it in the list does. `focused`: its radio had focus. */
  function openRow(r: Provider, focused = false) {
    // Selecting a row moves its fieldset outside the scrolling catalogue. Keep the
    // focused radio focused when React mounts it in that anchored position.
    restoreProviderFocus.current = focused ? r.id : null;
    if (oauthAttempt.current) void cancelOAuth();
    stopPlanSignIn();
    signInRunRef.current += 1;
    setOpen(r.id);
    // A failure belongs to the row that produced it. Left in place, a refused OpenAI
    // sign-in stayed on screen under the endpoint row's fields, where it read as a
    // complaint about the address just typed. The same goes for a failure setup sent
    // back here: a refused OpenAI key stayed under the Anthropic row.
    setFailure(null);
    onProviderChange?.();
    setSignInUrl(null);
    setBusy(false);
    setProgress(null);
    setDownload(null);
    // The first way in is the default, which is the plan wherever there is one.
    setLogin(r.logins[0] ?? null);
    // Fill from what is already on this machine, if anything.
    const kept =
      r.id === "openai"
        ? held.OPENAI_API_KEY
        : r.id === "anthropic"
          ? held.ANTHROPIC_API_KEY
          : undefined;
    setApiKey(kept ?? "");
    const nextPreset = ENDPOINT_PRESETS[r.id];
    const restoreEndpoint =
      r.id === "openai-compatible" ||
      (nextPreset && endpointProvider(held.OPENAI_BASE_URL) === r.id);
    setReuseEndpointKey(
      Boolean(restoreEndpoint) && held.saved?.modelApiKeys?.compatible === true,
    );
    if (restoreEndpoint && held.OPENAI_BASE_URL) {
      setBaseUrl(held.OPENAI_BASE_URL);
      setContainerBaseUrl(held.OPENAI_CONTAINER_BASE_URL ?? "");
      setModel(held.BOT_MODEL ?? nextPreset?.model ?? "");
    } else {
      setBaseUrl(nextPreset?.baseUrl ?? "");
      setContainerBaseUrl("");
      setModel(nextPreset?.model ?? signInModels[r.id] ?? "");
    }
  }

  const providerTile = (r: Provider) => (
    <label
      key={r.id}
      className={`tile wide${open === r.id ? " chosen" : ""}${row ? " beside-change" : ""}`}
    >
      <input
        type="radio"
        name="provider"
        className="tile-input"
        value={r.id}
        checked={open === r.id}
        onChange={(event) =>
          openRow(r, document.activeElement === event.currentTarget)
        }
      />
      {r.id === "openai-compatible" ? (
        <EndpointMark />
      ) : r.mark ? (
        <Mark id={r.mark} name={r.name} />
      ) : (
        // Its owner gives no mark we may use (shared/ai-provider-brands.ts): OpenBot's neutral
        // tile, never a letter or the name set small in it.
        <NoMark />
      )}
      <span className="tile-name">{r.name}</span>
      <span className="tile-summary">{r.summary}</span>
    </label>
  );
  const { first: rowsFirst, more: rowsAfterMore } = shownFirst(rows);

  const providerPicker = (
    <fieldset ref={providerPickerRef} className="picker providers">
      <legend className="sr-only">Model provider</legend>
      {/* Once one is chosen it stands alone, with Change to see them all again. */}
      {row ? (
        providerTile(row)
      ) : (
        <>
          {rowsFirst.map(providerTile)}
          {rowsAfterMore.length > 0 && (
            <>
              <div
                id="more-providers"
                className="more-providers"
                hidden={!showMore}
              >
                {showMore && rowsAfterMore.map(providerTile)}
              </div>
              {/*
               * Stays as Show less once pressed, rather than going: the press leaves focus on it,
               * and it is the way back to the short list.
               */}
              <button
                type="button"
                className="text-link show-more-providers"
                aria-expanded={showMore}
                aria-controls="more-providers"
                onClick={() => {
                  revealMore.current = !showMore;
                  setShowMore(!showMore);
                }}
              >
                {showMore ? "Show less" : "Show more"}
              </button>
            </>
          )}
        </>
      )}
      {row && (
        <button
          type="button"
          className="text-link change-provider"
          aria-label="Choose a different provider"
          onClick={chooseAnother}
        >
          Change
        </button>
      )}
    </fieldset>
  );

  return (
    <>
      {/* What runs behind this step is said at the sidebar's foot (`background`), not under the
          form: nothing in the step moves as it comes and goes, and it never spins beside it. */}
      <SetupRail foot={background}>
        {!returning && <Sections at="AI" />}
      </SetupRail>
      <div className="sheet setup-layout page-first provider-layout">
        <div className="setup-header-block">
          <h1>
            {returning ? "Refresh your AI connection" : "Connect your AI"}
          </h1>
          <p className="lede">
            Choose the AI your Bots use. Sign in with a plan you already have,
            or use an API key.
          </p>
        </div>

        {row && <div className="setup-provider-identity">{providerPicker}</div>}

        <div ref={setupBodyRef} className="setup-body">
          {googleSignInEnded && !row && (
            <div className="blocker google-sign-in-ended" role="alert">
              <h2>Google sign-in for Gemini has ended</h2>
              <p>Add a Gemini API key to keep your Bots running on Gemini.</p>
              <div className="row">
                <button
                  type="button"
                  disabled={!googleRow}
                  onClick={() => googleRow && openRow(googleRow)}
                >
                  Add a Gemini API key
                </button>
              </div>
            </div>
          )}
          {!row && providerPicker}

          {row && (
            <div className="setup-content setup-panel chosen-provider">
              {row.logins.length > 1 && (
                <div className="segmented" role="tablist">
                  {row.logins.map((option) => (
                    <button
                      type="button"
                      key={option}
                      role="tab"
                      aria-selected={login === option}
                      className={login === option ? "on" : ""}
                      onClick={() => {
                        if (login === "oauth" && option !== login)
                          void cancelOAuth();
                        // A refused sign-in says nothing about the API key tab, and the reverse.
                        if (option !== login) setFailure(null);
                        setLogin(option);
                      }}
                    >
                      {option === "plan"
                        ? "Sign in with my plan"
                        : option === "oauth"
                          ? "Sign in"
                          : "Use an API key"}
                    </button>
                  ))}
                </div>
              )}

              {login === "oauth" && (
                <>
                  {/* Set as the plan's description is, so its button has the same space above it. */}
                  <p className="lede">{oauthExplanation[row.id]}</p>
                  {oauthSignedIn === row.id ? (
                    <p className="lede">
                      {confirmed === row.id && <SignedInMark />}
                      Signed in to {row.name}.
                    </p>
                  ) : signInUrl ? (
                    <>
                      <StatusLine>
                        Waiting for you to approve sign-in in your browser.
                      </StatusLine>
                      {oauthCode && (
                        <p>
                          Verification code: <strong>{oauthCode}</strong>
                        </p>
                      )}
                      <ExternalLink href={signInUrl}>
                        Open sign-in page
                      </ExternalLink>
                      <button
                        type="button"
                        className="quiet"
                        onClick={cancelOAuth}
                      >
                        Cancel sign-in
                      </button>
                    </>
                  ) : null}
                  {!busy && (
                    <button
                      type="button"
                      className="quiet sign-in-with"
                      onClick={beginOAuth}
                    >
                      <ButtonMark id={row.mark} />
                      Sign in {oauthSignedIn === row.id ? "again " : ""}with{" "}
                      {row.name}
                    </button>
                  )}
                  {busy && !signInUrl && (
                    <StatusLine>Preparing sign-in…</StatusLine>
                  )}
                  <div className="field">
                    <label htmlFor="oauth-model">Model name</label>
                    <input
                      id="oauth-model"
                      value={model}
                      onChange={(event) => setModel(event.target.value)}
                      spellCheck={false}
                    />
                  </div>
                </>
              )}

              {login === "plan" &&
                (token || (savedPlan && !signInUrl && !busy) ? (
                  <>
                    <p className="lede">
                      {token && confirmed === row.id && <SignedInMark />}
                      {token
                        ? `Signed in to ${row.name}.`
                        : `A saved ${row.name} sign-in will be checked when you start.`}{" "}
                      Your plan will be used.
                    </p>
                    {!token && (
                      <button
                        type="button"
                        className="quiet sign-in-with"
                        disabled={busy}
                        onClick={beginSignIn}
                      >
                        <ButtonMark id={row.mark} />
                        Sign in again with {row.name}
                      </button>
                    )}
                  </>
                ) : signInUrl ? (
                  <>
                    <p className="lede">
                      Approve the request in your browser. {row.name} will
                      finish this on its own.
                    </p>
                    <StatusLine>Waiting for you to approve it…</StatusLine>
                    {/* Shown as well as opened. On a machine with no registered
                    browser the open does nothing and says nothing, and a wait
                    with no link is then a dead end. */}
                    <p className="fallback">
                      Didn't open?{" "}
                      <ExternalLink href={signInUrl}>
                        Open the sign-in page
                      </ExternalLink>
                    </p>
                  </>
                ) : (
                  <>
                    {row.id === "openai" && held.saved?.chatgptSignInChanged ? (
                      <p className="sign-in-changed" role="status">
                        ChatGPT's sign-in has changed. Sign in to ChatGPT again
                        to keep using your plan.
                      </p>
                    ) : (
                      <p className="lede">
                        {row.name} opens in your browser. You won't type
                        anything here or need an API key.
                      </p>
                    )}
                    <div className="provider-sign-in-actions">
                      <button
                        type="button"
                        className="quiet sign-in-with"
                        disabled={busy}
                        onClick={beginSignIn}
                      >
                        <ButtonMark id={row.mark} />
                        {busy ? "Starting…" : `Sign in with ${row.name}`}
                      </button>
                      {!busy &&
                        (row.id === "openai" || row.id === "anthropic") &&
                        held.saved?.modelSessions?.[row.id] !== false && (
                          <button
                            type="button"
                            className="quiet"
                            onClick={() =>
                              setReuse({ provider: row.id, login: "plan" })
                            }
                          >
                            Use a saved{" "}
                            {row.id === "anthropic" ? "Claude" : "ChatGPT"}{" "}
                            sign-in
                          </button>
                        )}
                    </div>
                    {busy &&
                      (download ? (
                        <SetupProgress
                          label="Sign-in download"
                          steps={[download]}
                        />
                      ) : (
                        <StatusLine>
                          {progress ?? "Preparing sign-in…"}
                        </StatusLine>
                      ))}
                  </>
                ))}

              {login === "api-key" && (
                <>
                  {savedApiKey && !apiKey ? (
                    <p className="lede">
                      A saved {row.name} API key will be used.
                    </p>
                  ) : null}
                  {!savedApiKey &&
                    (row.id === "openai" || row.id === "anthropic") &&
                    held.saved?.modelApiKeys?.[row.id] !== false && (
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => {
                          setApiKey("");
                          setReuse({ provider: row.id, login: "api-key" });
                        }}
                      >
                        Use a saved {row.name} API key
                      </button>
                    )}
                  <div className="field">
                    <label htmlFor="key">{row.name} API key</label>
                    <KeyInput id="key" value={apiKey} onChange={setApiKey} />
                  </div>
                </>
              )}

              {login === "endpoint" && (
                <>
                  {keptEndpoint && (
                    <p className="lede">
                      Using the endpoint at {keptEndpointHost}, set in OpenBot's
                      Settings. OpenBot keeps its address and key. To use a
                      different endpoint, enter its Base URL and key.
                    </p>
                  )}
                  {savedEndpointKey && !apiKey && (
                    <p className="lede">
                      A saved API key for this endpoint will be used.{" "}
                      {!fixedPreset && (
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => setReuseEndpointKey(false)}
                        >
                          Continue without the saved key
                        </button>
                      )}
                    </p>
                  )}
                  {!fixedPreset && (
                    <>
                      <div className="field">
                        <label htmlFor="base">Base URL</label>
                        <input
                          id="base"
                          value={baseUrl}
                          onChange={(e) => {
                            const next = e.target.value;
                            setBaseUrl(next);
                            if (
                              held.OPENAI_CONTAINER_BASE_URL &&
                              containerBaseUrl.trim() ===
                                held.OPENAI_CONTAINER_BASE_URL.trim() &&
                              next.trim() !== held.OPENAI_BASE_URL?.trim()
                            ) {
                              setContainerBaseUrl("");
                            }
                          }}
                          placeholder="https://…/v1"
                          spellCheck={false}
                        />
                      </div>
                      <details className="field">
                        <summary>Advanced compatible endpoint options</summary>
                        <label htmlFor="container-base">
                          Container Base URL, if different
                        </label>
                        <input
                          id="container-base"
                          value={containerBaseUrl}
                          onChange={(e) => setContainerBaseUrl(e.target.value)}
                          placeholder={
                            preset
                              ? "http://litellm:4000/v1"
                              : "http://ollama:11434/v1"
                          }
                          spellCheck={false}
                        />
                        <p className="footnote">
                          Leave this empty unless containers need a different
                          address for a locally hosted model. Remote endpoints
                          usually use the same Base URL.
                        </p>
                      </details>
                    </>
                  )}
                  {!fixedPreset && (
                    <div className="field">
                      <label htmlFor="model">Model name</label>
                      <input
                        id="model"
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        placeholder={
                          preset
                            ? "the name the proxy knows it by"
                            : "the name the endpoint knows it by"
                        }
                        spellCheck={false}
                      />
                    </div>
                  )}
                  {fixedPreset?.regions && (
                    <div className="field">
                      <label htmlFor="region">Region</label>
                      <select
                        id="region"
                        value={
                          bedrockRegionOf(baseUrl) ??
                          fixedPreset.regions[0]?.code ??
                          ""
                        }
                        onChange={(e) => {
                          const next = e.target.value;
                          setBaseUrl(addressIn(fixedPreset, next));
                          /*
                           * Bedrock pairs a model with its region: a profile of one geography
                           * isn't callable from another's. In the saved region the saved model
                           * stays; in any other, the preset's global profile, callable from all.
                           */
                          setModel(
                            bedrockRegionOf(held.OPENAI_BASE_URL) === next
                              ? (held.BOT_MODEL ?? fixedPreset.model)
                              : fixedPreset.model,
                          );
                        }}
                      >
                        {fixedPreset.regions.map((one) => (
                          <option key={one.code} value={one.code}>
                            {one.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="ekey">
                      {fixedPreset
                        ? `${row.name} API key`
                        : preset
                          ? `${row.name} API key, if it needs one`
                          : "API key, if the endpoint needs one"}
                    </label>
                    <KeyInput id="ekey" value={apiKey} onChange={setApiKey} />
                  </div>
                  {preset && (
                    <p className="footnote">
                      <ExternalLink key={preset.keyUrl} href={preset.keyUrl}>
                        {preset.keyLink}
                      </ExternalLink>
                    </p>
                  )}
                </>
              )}

              {connectionFailed && open === failedRow && (
                <div className="inline-failure" role="alert">
                  <p className="caution">
                    OpenBot couldn't use your saved AI connection. Check it,
                    then try again.
                  </p>
                </div>
              )}

              {/* Said before it happens rather than diagnosed after the Bots stop answering. */}
              {failure && <InlineFailure problem={failure} />}

              {/* About what a plan or a sign-in draws on, so said only where the person signs in with
              one. On Windows G it sat under "Anthropic API key", where it does not apply. */}
              {row.caution && (login === "plan" || login === "oauth") && (
                <p className="caution">
                  {row.caution.says}{" "}
                  <ExternalLink href={row.caution.reads_more_at}>
                    What this means
                  </ExternalLink>
                </p>
              )}
            </div>
          )}

          {setupFailure}
        </div>

        {/* Actions stay outside the scrolling catalogue and authentication body. */}
        <div className="setup-footer step-footer">
          <div className="row">
            {onBack && (
              <button
                type="button"
                className="quiet"
                onClick={onBack}
                disabled={starting}
              >
                Back
              </button>
            )}
            <button
              type="button"
              disabled={starting || !row || !login || !ready}
              onClick={continueWithChoice}
            >
              Continue
            </button>
          </div>
          {/* Under the form, never above it: what runs behind this step comes and goes while the
          person types here, and nothing above the fields may move. See `BehindSlot`. */}
          {status}
        </div>
      </div>
    </>
  );
}

/**
 * An API key field: the app's `InputGroup`, an input with an inline-end addon holding a ghost
 * `icon-xs` `InputGroupButton` that shows and hides the key. Mirrored in styles.css (`.input-group`).
 *
 * The key's text stops short of the button. On Windows, WebView2 drew Edge's own eye inside the
 * bare password field, and the key's dots ran under it; that eye is hidden, so there is one eye on
 * every platform, and it is this one.
 */
function KeyInput({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [shown, setShown] = useState(false);
  const Eye = shown ? IconEyeOff : IconEye;
  return (
    <div className="input-group" data-slot="input-group">
      <input
        id={id}
        data-slot="input-group-control"
        type={shown ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
      />
      <div
        className="input-group-addon"
        data-slot="input-group-addon"
        data-align="inline-end"
      >
        <button
          type="button"
          className="input-group-button"
          data-size="icon-xs"
          aria-label={shown ? "Hide API key" : "Show API key"}
          onClick={() => setShown((now) => !now)}
        >
          <Eye aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** The tick beside "Signed in" for the second before the screen moves on by itself. */
function SignedInMark() {
  return (
    <span className="signed-in-mark" aria-hidden="true">
      ✓{" "}
    </span>
  );
}
