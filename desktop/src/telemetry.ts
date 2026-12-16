import { invoke } from "@tauri-apps/api/core";
import type { DesktopBusinessPlace } from "../../shared/openbot-for-business";
import type { ModelChoice } from "./ProviderPicker";

/**
 * `connect` is the Start step, where OpenBot on this computer starts. `connect_openbot` is the
 * first screen with an OpenBot that runs elsewhere chosen: the address field. The address itself is
 * never part of an event.
 */
export type SetupStep =
  | "welcome"
  | "install"
  | "account"
  | "model"
  | "connect"
  | "connect_openbot";

const HARNESSES = {
  crewai: "crewai",
  llamaindex: "llamaindex",
  agno: "agno",
  langgraph: "langgraph",
  "langgraph-ts": "langgraph_ts",
  "google-adk": "google_adk",
  "pydantic-ai": "pydantic_ai",
  "microsoft-agent-framework": "microsoft_agent_framework",
  "claude-agent-sdk": "claude_agent_sdk",
  strands: "strands",
  ag2: "ag2",
  langroid: "langroid",
  mastra: "mastra",
  "byo-url": "byo_url",
} as const;

type Harness = (typeof HARNESSES)[keyof typeof HARNESSES];

export type SetupEvent =
  | { kind: "step_viewed"; step: SetupStep }
  | { kind: "harness_chosen"; harness: Harness }
  | {
      kind: "model_chosen";
      provider:
        | "openai"
        | "anthropic"
        | "google"
        | "xai"
        | "cloudflare"
        | "compatible"
        | "none";
      credential_path: "subscription" | "api_key" | "oauth" | "none";
      custom_base_url: boolean;
    }
  /*
   * OpenBot for Business's booker came on screen because it was picked, and a call booked in its
   * calendar: where, and nothing else (`BusinessBooker`).
   */
  | { kind: "business_opened"; place: DesktopBusinessPlace }
  | { kind: "business_booked"; place: DesktopBusinessPlace }
  /*
   * The first screen's connection to an OpenBot that runs elsewhere, by the screen it was made on:
   * OpenBot Cloud's sign-in (`cloud`) or a company's OpenBot by its address (`connect_openbot`).
   * How it went and how long it took, and nothing else: never the address (`useConnectToOpenBot`).
   */
  | {
      kind: "openbot_connect";
      screen: ConnectScreen;
      // `completed` is the shell's own to say (`connect_to_openbot`), and refused from here.
      outcome: "started" | "failed" | "cancelled";
      duration_ms?: number;
      /** For `failed` only: why, from a closed list (`connectFailure`). */
      reason?: ConnectFailure;
    };

/** The first screen's two ways to connect to an OpenBot that runs elsewhere. */
export type ConnectScreen = "cloud" | "connect_openbot";

/*
 * Why a connection failed, by the kind of problem the shell gave (`connected::Kind`), as the shell's
 * own list says it (`setup_finished::ConnectFailure`, which checks this list against its own). A
 * kind not here is `other`. Never the address, the host or the sentence shown.
 */
const CONNECT_FAILURES = {
  "address-invalid": "address_invalid",
  unreachable: "unreachable",
  busy: "busy",
  "not-openbot": "not_openbot",
  "single-person": "single_person",
  "too-old": "server_too_old",
  "app-too-old": "app_too_old",
  "app-too-old-security": "app_too_old",
  "sign-in-cancelled": "sign_in_cancelled",
  "sign-in-failed": "sign_in_failed",
  "sign-in-expired": "sign_in_expired",
  "access-refused": "access_refused",
  "session-ended": "session_ended",
  "credential-store": "credential_store",
} as const;

export type ConnectFailure =
  | (typeof CONNECT_FAILURES)[keyof typeof CONNECT_FAILURES]
  | "other";

/** The reason for a problem of `kind`, or `other` for a kind this list does not know, or none. */
export function connectFailure(
  kind: string | null | undefined,
): ConnectFailure {
  for (const [known, reason] of Object.entries(CONNECT_FAILURES)) {
    if (kind === known) return reason;
  }
  return "other";
}

export function harnessChoiceEvent(id: string): SetupEvent | null {
  // Match values rather than indexing with an arbitrary string, including prototype keys.
  for (const [known, harness] of Object.entries(HARNESSES)) {
    if (id === known) return { kind: "harness_chosen", harness };
  }
  return null;
}

export function modelChoiceEvent(
  choice: ModelChoice | null,
): SetupEvent | null {
  if (choice === null) {
    return {
      kind: "model_chosen",
      provider: "none",
      credential_path: "none",
      custom_base_url: false,
    };
  }
  const { provider, login } = choice;
  if (
    (provider === "openai" || provider === "anthropic") &&
    (login === "plan" || login === "api-key")
  ) {
    return {
      kind: "model_chosen",
      provider,
      credential_path: login === "plan" ? "subscription" : "api_key",
      custom_base_url: Boolean(choice.baseUrl?.trim()),
    };
  }
  if (
    (provider === "google" ||
      provider === "xai" ||
      provider === "cloudflare") &&
    login === "oauth"
  ) {
    return {
      kind: "model_chosen",
      provider,
      credential_path: "oauth",
      custom_base_url: Boolean(choice.baseUrl?.trim()),
    };
  }
  if (provider === "openai-compatible" && login === "endpoint") {
    return {
      kind: "model_chosen",
      provider: "compatible",
      credential_path:
        choice.apiKey?.trim() || choice.saved === true ? "api_key" : "none",
      custom_base_url: Boolean(choice.baseUrl?.trim()),
    };
  }
  return null;
}

export function recordSetupEvent(event: SetupEvent | null): void {
  if (event === null) return;
  // Native code owns validation, opt-out, and delivery. Analytics never gate setup.
  void invoke<void>("record_setup_event", { event }).catch(() => undefined);
}
