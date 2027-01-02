import type { UpdateReadiness } from "@openbot/shared/desktop-updates";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { desktopShell } from "./shell";

/**
 * Settings → This computer, read from the OpenBot Desktop app rather than the server.
 *
 * Inside Desktop the page is loaded in the desktop app's own window, which lets exactly this app's
 * origin call the commands of one plugin (`openbot-desktop`). In a plain browser there is no
 * desktop app, `desktopShell()` is null, and the page says so instead of asking.
 */

/** One container or host process, and its memory where it could be measured. */
export type DesktopPart = { name: string; memoryBytes: number | null };

/** What the desktop app reports about what it runs here. */
export type DesktopStatus = {
  /** OpenBot answers on its own address, whoever started it. */
  openbotRunning: boolean;
  /**
   * The desktop app holds OpenBot's processes, so Restart can bring them back. False for an OpenBot
   * left running by an earlier session of the desktop app that ended without quitting.
   */
  openbotHeld: boolean;
  processes: DesktopPart[];
  containers: DesktopPart[];
  /** The local Intelligence stack recorded for this installation; null when there is none. */
  intelligenceStack: string | null;
  intelligenceContainers: DesktopPart[];
  /** "docker" or "podman", answering now; null when no container engine answers. */
  engine: "docker" | "podman" | null;
  /**
   * True in the Self-Contained build: OpenBot runs as processes the desktop app owns, on no
   * container engine. Absent from a desktop app that runs it in containers, or one from before.
   */
  native?: boolean;
  root: string;
  appPort: number | null;
  version: string;
  build: string;
  /**
   * The folder the desktop app writes its log file to. Absent from a desktop app older than the
   * log, which has no Open log folder to offer.
   */
  logFolder?: string | null;
};

/** The Intelligence CLI's own end-to-end readiness. */
export type IntelligenceReadiness =
  | "ready"
  | "starting"
  | "stopped"
  | "degraded"
  | "unknown";

/**
 * A newer OpenBot Desktop, as the desktop app last read it from its update feed. The app reads the
 * feed itself, at launch and about every 15 minutes; this page only asks the app, so a browser
 * showing a self-hosted OpenBot (no desktop app around it) never asks anybody.
 */
export type DesktopAppUpdate = {
  /** The version to offer; null when there is none, or this person closed the banner on it. */
  version: string | null;
  /** The desktop app's own version. */
  current: string;
  /** Set from the click on Update and restart until the app restarts. */
  installing: {
    downloaded: number;
    total: number | null;
    restarting: boolean;
  } | null;
  /**
   * False on a build that never updates itself: an internal build, or one without the updater, as
   * every candidate and beta signed before they carried it is (`DesktopDownloadBanner`). Absent
   * from a desktop app older than the field, which still answers a check.
   */
  updatesItself?: boolean;
  /**
   * How ready the newer version is to install: downloading in the background, or all here. Null
   * before the app starts on it, and absent from a desktop app older than the field.
   */
  ready?: UpdateReadiness | null;
  /**
   * True when Update and restart asks to move to Applications first, in the desktop app's own
   * dialog: it is open from its disk image. Absent from a desktop app older than the field.
   */
  movesFirst?: boolean;
  /**
   * True when the OpenBot running here has an update downloaded and ready, which its Restart
   * applies (Self-Contained downloads its own updates in the background). Absent from a desktop
   * app older than the field, and never true on one that runs OpenBot in containers.
   */
  restartToUpdate?: boolean;
};

/**
 * What the desktop app found when asked to check for updates now: it reads its update feed at once.
 * A newer version is named even if this person closed the banner on it, because they asked.
 */
export type DesktopAppUpdateCheck =
  | {
      found: "available";
      version: string;
      current: string;
      ready?: UpdateReadiness | null;
    }
  | { found: "upToDate"; current: string }
  | { found: "installing"; version: string; current: string }
  /** This build never updates itself: an internal or candidate build. */
  | { found: "notOffered"; current: string };

/**
 * Which AI provider and sign-in OpenBot starts with, as the desktop app last saved it. Never a key
 * or a token: the setup window holds those, and changing the connection happens there.
 */
export type DesktopAiConnection = {
  /** The connection chosen in setup; null before one was. */
  kind:
    | "open-ai-api-key"
    | "anthropic-api-key"
    | "claude-plan"
    | "chat-gpt-plan"
    | "compatible-endpoint"
    | "google-oauth"
    | "xai-oauth"
    | "cloudflare-oauth"
    | null;
  /** The model named in setup. Only an address or a provider sign-in names one. */
  model: string | null;
  /** A custom address's host, and nothing else of the address. */
  endpointHost: string | null;
};

/**
 * Settings' Share usage data, as the desktop app keeps it. Off is the same opt-out as
 * `COPILOTKIT_TELEMETRY_DISABLED`; when that variable (or `DO_NOT_TRACK`) is set where the app was
 * launched, sharing is off and Settings cannot turn it on.
 */
export type DesktopUsageData = {
  shared: boolean;
  offByEnvironment: boolean;
};

/**
 * Where the OpenBot this window shows runs: on this computer, which the desktop app started itself,
 * or somewhere else, at an address the person typed and signed in to. Never the sign-in itself: the
 * desktop app keeps that and the page never holds it.
 */
export type DesktopConnection =
  /**
   * `canConnect`: the desktop app is one that can connect to an OpenBot elsewhere. `moveToCloud`:
   * its build offers OpenBot Cloud and this OpenBot hasn't moved there, so it can move everything
   * there from this computer.
   */
  | { mode: "local"; address: null; canConnect: boolean; moveToCloud: boolean }
  | { mode: "connected"; address: string };

const ON_THIS_COMPUTER: DesktopConnection = {
  mode: "local",
  address: null,
  canConnect: false,
  moveToCloud: false,
};

export const desktopKeys = {
  all: ["desktop"] as const,
  connection: ["desktop", "connection"] as const,
  aiConnection: ["desktop", "ai-connection"] as const,
  usageData: ["desktop", "usage-data"] as const,
  status: (memory: boolean) => ["desktop", "status", { memory }] as const,
  intelligence: ["desktop", "intelligence"] as const,
  appUpdate: ["desktop", "app-update"] as const,
  licence: ["desktop", "licence"] as const,
  earlier: ["desktop", "earlier-openbot"] as const,
};

/**
 * The earlier OpenBot kept on this computer after its move to OpenBot Cloud, as the desktop app says
 * it (`earlier_openbot`): what it is, the warning before Open, the question before Remove, and
 * whether the app is stopping it (`stopping`) or couldn't (`problem`). `openable` false: only what a
 * Remove kept, or a machine with no record of it, is left, and nothing of it opens. A desktop app
 * from before it sends none, and offers Open.
 */
export type EarlierOpenBot = {
  said: string;
  warning: string;
  question: string;
  stopping: boolean;
  problem: string | null;
  openable?: boolean;
};

/** How often the earlier OpenBot is read again while the desktop app stops it. */
const EARLIER_STOPPING_EVERY_MS = 1_000;

/**
 * The earlier OpenBot kept on this computer, or null: none kept, or a desktop app from before the
 * question. Read again each second while it is being stopped.
 */
export function earlierOpenBotQueryOptions() {
  return queryOptions({
    queryKey: desktopKeys.earlier,
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: async (): Promise<EarlierOpenBot | null> => {
      try {
        return (
          (await invokeDesktop<EarlierOpenBot | null>("earlier_openbot")) ??
          null
        );
      } catch (refusal) {
        if (unknownDesktopCommand(refusal)) return null;
        throw refusal;
      }
    },
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.stopping ? EARLIER_STOPPING_EVERY_MS : false,
  });
}

/**
 * The free license of the backend OpenBot Desktop runs on this computer, as the desktop app's last
 * status read it (`licence` in desktop_page.rs): whether it is valid, and when it ends. Never the
 * license itself.
 */
export type DesktopLicence = {
  licence:
    | "valid"
    | "expired"
    | "missing"
    | "invalid"
    | "organization-mismatch";
  /** When it ends, as an ISO-8601 instant; null when the desktop app couldn't read it. */
  expiresAt: string | null;
};

const PLUGIN = "plugin:openbot-desktop";

/** One command of the desktop app's plugin. Rejects outside Desktop, which no caller reaches. */
export async function invokeDesktop<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const shell = desktopShell();
  if (!shell) throw new Error("This page needs the OpenBot desktop app.");
  return (await shell.invoke(`${PLUGIN}|${command}`, args)) as T;
}

/** What a refusal from the desktop app says: its string, an error's message, or nothing. */
export function desktopRefusalSaid(refusal: unknown): string {
  if (typeof refusal === "string") return refusal;
  if (refusal instanceof Error) return refusal.message;
  return "";
}

/**
 * Whether a refusal is Tauri's for a command the desktop app doesn't have: "openbot-desktop.<command> not allowed.
 * Command not found" (tauri/src/ipc/authority.rs), or "Command <command> not found" from the webview. That is a
 * desktop app from before the command.
 */
export function unknownDesktopCommand(refusal: unknown): boolean {
  return /\b(command|plugin)\b[^.]*\bnot found\b/i.test(
    desktopRefusalSaid(refusal),
  );
}

/**
 * Whether a refusal is Tauri's own for a command this window can't call: one the desktop app doesn't
 * have ({@link unknownDesktopCommand}), or one its capabilities don't allow this page. Tauri 2.12's
 * words (tauri/src/ipc/authority.rs, tauri/src/webview/mod.rs): "openbot-desktop.<command> not
 * allowed. Command not found", "openbot-desktop.<command> not allowed. Permissions associated with
 * this command: …", "<command> not allowed on origin […]…", "<command> not allowed on window …",
 * "Command <command> not allowed by ACL", "Command <command> not found", "plugin <name> not found".
 * Either way, a desktop app older than the command: an answer from the command itself never says so.
 */
export function desktopLacksCommand(refusal: unknown): boolean {
  return (
    unknownDesktopCommand(refusal) ||
    // Tauri names the command first: `<plugin>.<command> not allowed…`, or `Command <command> not allowed by ACL`.
    /^\s*(command\s+\S+|[\w-]+\.[\w-]+)\s+not allowed\b/i.test(
      desktopRefusalSaid(refusal),
    )
  );
}

/**
 * Whether this window shows an OpenBot on this computer or one it is connected to. In a browser,
 * and in a desktop app from before it could connect (which refuses the question the same way every
 * time), the answer is this computer. It does not change while the page shows: changing it sends
 * the window back to setup.
 */
export function desktopConnectionQueryOptions() {
  return queryOptions({
    queryKey: desktopKeys.connection,
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: async (): Promise<DesktopConnection> => {
      if (desktopShell() === null) return ON_THIS_COMPUTER;
      try {
        const answer = await invokeDesktop<{
          mode?: string;
          address?: string | null;
          moveToCloud?: boolean;
        }>("connection");
        return answer?.mode === "connected" && answer.address
          ? { mode: "connected", address: answer.address }
          : {
              mode: "local",
              address: null,
              canConnect: true,
              moveToCloud: answer?.moveToCloud === true,
            };
      } catch {
        return ON_THIS_COMPUTER;
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/**
 * Whether an account menu offers "Connect to an OpenBot": OpenBot Desktop showing the OpenBot on
 * this computer, in a desktop app that can connect elsewhere (OpenBot Cloud or a company's own), with
 * nobody signed in here. Where there is a Sign out, it sits in that place instead. One rule for
 * every account menu, the new design's and today's.
 */
export function useConnectElsewhereOffered(signOutOffered: boolean): boolean {
  const connection = useQuery({
    ...desktopConnectionQueryOptions(),
    enabled: desktopShell() !== null,
  }).data;
  return (
    !signOutOffered &&
    connection?.mode === "local" &&
    connection.canConnect === true
  );
}

/**
 * How often Settings, This computer measures memory again while it shows: as often as OpenBot
 * Desktop's Status window does. Each measure has Docker sample every container (`docker stats`), which
 * starts a process for each, so it is not a figure to follow second by second.
 */
export const DESKTOP_MEMORY_EVERY_MS = 30_000;

/**
 * What runs here, in two reads. Without `memory` it answers in milliseconds, with every container
 * listed and none measured, so the page draws at once. With `memory` it takes about two seconds,
 * because Docker samples before it reports, and fills the figures in; that one repeats every
 * {@link DESKTOP_MEMORY_EVERY_MS} while the page shows, since memory moves. It used to repeat every
 * five seconds, which kept Docker sampling all day on a page left open.
 */
export function desktopStatusQueryOptions({ memory }: { memory: boolean }) {
  return queryOptions({
    queryKey: desktopKeys.status(memory),
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: (): Promise<DesktopStatus> => invokeDesktop("status", { memory }),
    refetchInterval: memory ? DESKTOP_MEMORY_EVERY_MS : false,
  });
}

/**
 * Intelligence's readiness, asked on arrival and after an action here, never on a timer: the
 * desktop app's own Intelligence calls take the same lock, and polling it would make them fail as
 * busy.
 */
export function intelligenceReadinessQueryOptions() {
  return queryOptions({
    queryKey: desktopKeys.intelligence,
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: async (): Promise<IntelligenceReadiness> =>
      (
        await invokeDesktop<{ readiness: IntelligenceReadiness }>(
          "intelligence",
          { action: "status" },
        )
      ).readiness,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/**
 * The update banner's offer. Asked only inside the Desktop window; anywhere else it is never asked.
 * A read of the app's memory, so asking every minute costs nothing, and twice a second while an
 * update downloads, for its progress. An older desktop app has no such command and refuses it the
 * same way every time, so a refusal is not retried: there is just no banner.
 */
export function desktopAppUpdateQueryOptions() {
  return queryOptions({
    queryKey: desktopKeys.appUpdate,
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: (): Promise<DesktopAppUpdate> => invokeDesktop("update_offer"),
    enabled: desktopShell() !== null,
    retry: false,
    // Every five seconds while it downloads in the background, so its share moves on screen.
    refetchInterval: (query) =>
      query.state.data?.installing
        ? 500
        : query.state.data?.ready?.state === "preparing"
          ? 5_000
          : 60_000,
  });
}

/**
 * The license banner's license. Asked only inside the Desktop window. Null before the desktop app
 * has read it, while it is connected to an OpenBot elsewhere (which refuses the question), and from
 * a desktop app older than the command: in each there is just no banner, and nothing is thrown. A
 * read of the app's memory, so asking every ten minutes costs nothing; the page counts the days
 * itself, so a page left open shows the banner the day it should.
 */
export function desktopLicenceQueryOptions() {
  return queryOptions({
    queryKey: desktopKeys.licence,
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: async (): Promise<DesktopLicence | null> => {
      try {
        return (await invokeDesktop<DesktopLicence | null>("licence")) ?? null;
      } catch {
        return null;
      }
    },
    enabled: desktopShell() !== null,
    retry: false,
    refetchInterval: 10 * 60_000,
  });
}

/**
 * OpenBot Desktop's own version, as it says it with its update offer (`update_offer`'s `current`):
 * what the page shows beside the person's name inside the Desktop window
 * (components/layout/openbot-version.tsx). Undefined in a browser, and from a desktop app from
 * before the command said it.
 */
export function desktopAppVersion(
  offer: Pick<DesktopAppUpdate, "current"> | undefined,
): string | undefined {
  const current = offer?.current;
  return typeof current === "string" && current.trim()
    ? current.trim()
    : undefined;
}

/**
 * Settings' AI model row. Asked only inside the Desktop window. An older desktop app has no such
 * command and refuses it every time, so a refusal is not retried: there is just no row.
 */
export function desktopAiConnectionQueryOptions() {
  return queryOptions({
    queryKey: desktopKeys.aiConnection,
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: (): Promise<DesktopAiConnection> => invokeDesktop("ai_connection"),
    enabled: desktopShell() !== null,
    retry: false,
  });
}

/**
 * Settings' Share usage data row. Asked only inside the Desktop window; an older desktop app has
 * no such command and refuses it every time, so a refusal is not retried and there is no row.
 */
export function desktopUsageDataQueryOptions() {
  return queryOptions({
    queryKey: desktopKeys.usageData,
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: (): Promise<DesktopUsageData> => invokeDesktop("usage_data"),
    enabled: desktopShell() !== null,
    retry: false,
  });
}

/** "1.2 GB", "340 MB": decimal, as macOS reports memory. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/** What a list of parts uses together, or null when none of them could be measured. */
export function totalMemory(parts: DesktopPart[]): number | null {
  const measured = parts.filter((part) => part.memoryBytes !== null);
  if (measured.length === 0) return null;
  return measured.reduce((sum, part) => sum + (part.memoryBytes ?? 0), 0);
}

/** Everything a support person needs, and nothing secret: no keys, tokens or addresses with them. */
export function diagnostics(
  status: DesktopStatus,
  readiness: IntelligenceReadiness | undefined,
): string {
  const parts = (list: DesktopPart[]) =>
    list.length === 0
      ? "none"
      : list
          .map(
            (part) =>
              `${part.name} ${part.memoryBytes === null ? "?" : formatBytes(part.memoryBytes)}`,
          )
          .join(", ");
  return [
    `OpenBot Desktop ${status.version} (${status.build})`,
    `Installed in ${status.root}${status.appPort ? `, app on port ${status.appPort}` : ""}`,
    // Self-Contained runs on no container engine and keeps its backend in its own processes.
    ...(status.native
      ? []
      : [`Container engine: ${status.engine ?? "not answering"}`]),
    `OpenBot: ${status.openbotRunning ? "running" : "stopped"}`,
    `  processes: ${parts(status.processes)}`,
    `  containers: ${parts(status.containers)}`,
    ...(status.intelligenceStack
      ? [
          `Backend: ${status.intelligenceStack}, ${readiness ?? "not checked"}`,
          `  containers: ${parts(status.intelligenceContainers)}`,
        ]
      : status.native
        ? []
        : ["Backend: not on this computer"]),
  ].join("\n");
}
