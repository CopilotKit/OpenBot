/**
 * What a person sends us when something in OpenBot Mobile goes wrong: what failed, where, on which release and
 * build, on which phone, and against which OpenBot. Shared from "Share details" under an error (../src/components/
 * notice.tsx, a failed reply in app/conversation.tsx) and from Account's "Report a problem".
 *
 * Only what finds the failure on the server: ids, never what anybody wrote. A screen's address keeps the ids it was
 * opened with (`ID_PARAMS`) and drops the rest, which can carry a draft message or a sign-in's code. No keys or
 * tokens are in reach of it. It imports nothing, so it can be tested without a phone.
 */

/** The address parameters that only name something, and are what the server finds a failure by. */
export const ID_PARAMS: Record<string, string> = {
  channelId: "Conversation",
  botId: "Bot",
  agentId: "Bot",
  routineId: "Routine",
  requestId: "Approval",
  appId: "Connector",
};

export type DetailsContext = {
  /** The screen's path, as Expo Router names it. */
  screen?: string;
  /** The screen's address parameters; only those in `ID_PARAMS` are kept. */
  params?: Record<string, unknown>;
  /** The run a failed reply came from. */
  runId?: string;
  /** A failed reply the server keeps. */
  messageId?: string;
};

export type DetailsEnvironment = {
  /** The OpenBot release the app was built from (../src/release.ts). */
  release?: string;
  /** The store version and build. */
  appVersion?: string | null;
  build?: string | null;
  /** The JavaScript update running, where it is not the one the build shipped with. */
  updateId?: string | null;
  os: string;
  osVersion: string | number;
  device?: string | null;
  /** The OpenBot the phone is signed in to. */
  server: string;
  at: Date;
};

/**
 * Which OpenBot Mobile this is, as Account says it at its foot: "OpenBot Mobile v1.2.17 · build 1.0.1 (42)". The
 * release is the one the web app and OpenBot Desktop show beside the person's name, written the same way (`v`
 * and the number); the build is the store's version and build number, which say which install it is. A build
 * from outside the stores (a development build) has no build number, and says the release alone.
 *
 * Reported in dogfooding (Mark, 11 Dec 2026): the web app and OpenBot Desktop show their version, OpenBot
 * Mobile showed none, and a bug report needs it. ChatGPT's and Slack's phone apps say theirs at the foot of
 * their settings, which is where Account says it.
 */
export function versionLine(
  environment: Pick<DetailsEnvironment, "release" | "appVersion" | "build">,
): string {
  const release = environment.release?.trim().replace(/^v/, "");
  const store = environment.appVersion?.trim();
  const number = environment.build?.trim();
  const build = store
    ? `build ${store}${number ? ` (${number})` : ""}`
    : number
      ? `build ${number}`
      : undefined;
  return [`OpenBot Mobile${release ? ` v${release}` : ""}`, build]
    .filter(Boolean)
    .join(" · ");
}

/** The report, as plain text: the error's own line first, then one fact a line. */
export function detailsText(
  error: string | undefined,
  context: DetailsContext,
  environment: DetailsEnvironment,
): string {
  const ids: string[] = [];
  const named = new Set<string>();
  for (const [key, label] of Object.entries(ID_PARAMS)) {
    const value = context.params?.[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const line = `${label}: ${value.trim()}`;
    if (named.has(line)) continue;
    named.add(line);
    ids.push(line);
  }
  const app = [
    environment.appVersion,
    environment.build ? `(${environment.build})` : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  return [
    ...(error?.trim() ? [`Error: ${error.trim()}`] : []),
    ...(context.screen ? [`Screen: ${context.screen}`] : []),
    ...ids,
    ...(context.runId ? [`Run: ${context.runId}`] : []),
    ...(context.messageId ? [`Message: ${context.messageId}`] : []),
    `OpenBot: ${environment.release ?? "version not known"}`,
    ...(app ? [`App: ${app}`] : []),
    ...(environment.updateId ? [`Update: ${environment.updateId}`] : []),
    `Phone: ${[environment.device, `${environment.os} ${environment.osVersion}`].filter(Boolean).join(", ")}`,
    `Server: ${environment.server}`,
    `When: ${environment.at.toISOString()}`,
  ].join("\n");
}
