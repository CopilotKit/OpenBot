import type { OnePasswordFilled } from "@/lib/desktop/onepassword";
import type { ShellIpc } from "@/lib/desktop/shell";
import type { DesktopSpeechEvent } from "@/lib/desktop/speech";

/**
 * THE OPENBOT DESKTOP WINDOW, AS THE PAGE SEES IT: Tauri's `__TAURI_INTERNALS__`, with the desktop app's speech
 * commands (desktop/src-tauri/src/desktop_page.rs) answering as they do. A channel is a callback registered with
 * `transformCallback` and passed as `__CHANNEL__:<id>`; the desktop calls it with `{ message, index }` per event and
 * `{ end: true, index }` once it lets the channel go (tauri/src/ipc/channel.rs, Tauri 2.12). The events are the shapes
 * `speech::Event` serialises to, pinned on the Rust side (`events_are_shaped_as_the_page_reads_them`).
 * Its 1Password commands answer as `onepassword` and `fill` say.
 */

export type ShellCall = { command: string; args?: Record<string, unknown> };

export type DesktopShellOptions = {
  /** What `speech_available` answers; a function to answer per call. Rejects when null: a desktop app without it. */
  availability?: string | null | ((language: string) => string);
  /** What the desktop hears once listening starts, after its start. */
  heard?: DesktopSpeechEvent[];
  /** What it hands over when asked to stop, before its end. */
  atStop?: DesktopSpeechEvent[];
  /**
   * The problem the desktop answers each start with while set, as on a computer with no microphone
   * (`audio-capture`): its error, then its end, and never a start (speech.rs, `Emitter::fail`). Read at each start,
   * so a test can plug a microphone in.
   */
  fails?: string;
  /**
   * What `onepassword_available` answers, or a function that answers each call (a rejection from it is a refusal
   * by the shell, such as a permission the window lacks). Absent or null: rejects as Tauri does a command the
   * desktop doesn't have, with its sentence as a string, which is what a desktop app from before 1Password fills
   * answers.
   */
  onepassword?: { available?: boolean } | null | (() => Promise<unknown>);
  /**
   * How `onepassword_fill` answers, given the page's arguments. Absent: rejects as Tauri does a command the desktop
   * doesn't have. Tauri reads the arguments before the command runs, so a call without a string `signInRequestId`
   * is refused before `fill` is asked. Reject with a string to answer as the desktop does when it refuses: Tauri
   * hands the page the command's error as is, a string and never an Error.
   */
  fill?: (
    args: Record<string, unknown> | undefined,
  ) => Promise<OnePasswordFilled>;
  /** Deliver each pair of channel messages the wrong way round, as two evaluations may land. */
  reorder?: boolean;
  /**
   * What `connection` answers OpenBot's page (desktop_page.rs, `connection_now(app, false)`): where
   * the OpenBot this window shows runs, serialised as `Connection` is, in camelCase, with no
   * `signedIn`. Absent: null, as before the fixture answered it.
   */
  connection?: {
    mode: "local" | "connected";
    address: string | null;
    organizationId: string | null;
    moveToCloud?: boolean;
  };
};

type Internals = { __TAURI_INTERNALS__?: ShellIpc };

export function installDesktopShell(options: DesktopShellOptions = {}) {
  const calls: ShellCall[] = [];
  const callbacks = new Map<number, (message: unknown) => void>();
  let nextCallback = 1;
  let nextSession = 1;
  const sessions = new Map<
    number,
    { callback: number; index: number; ended: boolean }
  >();

  function deliver(session: number, events: DesktopSpeechEvent[], end = false) {
    const open = sessions.get(session);
    if (!open || open.ended) return;
    const messages: unknown[] = events.map((message) => ({
      message,
      index: open.index++,
    }));
    if (end) {
      messages.push({ message: { type: "end" }, index: open.index++ });
      messages.push({ end: true, index: open.index++ });
      open.ended = true;
    }
    if (options.reorder)
      for (let at = 0; at + 1 < messages.length; at += 2)
        [messages[at], messages[at + 1]] = [messages[at + 1], messages[at]];
    const callback = callbacks.get(open.callback);
    setTimeout(() => {
      for (const message of messages) callback?.(message);
    }, 0);
  }

  const shell: ShellIpc = {
    transformCallback(callback) {
      const id = nextCallback++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    async invoke(command, args) {
      calls.push({ command, args });
      const name = command.replace("plugin:openbot-desktop|", "");
      switch (name) {
        case "speech_available": {
          const answer = options.availability;
          if (answer === null) throw new Error("command not found");
          if (typeof answer === "function")
            return answer(String(args?.language));
          return answer ?? "available";
        }
        case "speech_start": {
          const channel = String(args?.onEvent ?? "");
          const callback = Number(channel.replace("__CHANNEL__:", ""));
          if (!channel.startsWith("__CHANNEL__:") || !callbacks.has(callback))
            throw new Error("invalid channel");
          const session = nextSession++;
          sessions.set(session, { callback, index: 0, ended: false });
          if (options.fails)
            deliver(session, [{ type: "error", error: options.fails }], true);
          else deliver(session, [{ type: "start" }, ...(options.heard ?? [])]);
          return session;
        }
        case "speech_stop":
          deliver(Number(args?.session), options.atStop ?? [], true);
          return null;
        case "speech_abort":
          deliver(Number(args?.session), [], true);
          return null;
        case "onepassword_available": {
          const answer = options.onepassword;
          if (typeof answer === "function") return answer();
          return answer ?? Promise.reject(notFound(name));
        }
        case "onepassword_fill":
          if (!options.fill) return Promise.reject(notFound(name));
          if (typeof args?.signInRequestId !== "string")
            return Promise.reject(
              `invalid args \`signInRequestId\` for command \`${name}\`: command ${name} missing required key signInRequestId`,
            );
          return options.fill(args);
        case "connection":
          return options.connection ?? null;
        default:
          return null;
      }
    },
  };
  (window as Internals).__TAURI_INTERNALS__ = shell;
  return { shell, calls };
}

/** Tauri's refusal of a command the desktop app doesn't have (tauri/src/ipc/authority.rs, Tauri 2.12). */
export function notFound(command: string) {
  return `openbot-desktop.${command} not allowed. Command not found`;
}

export function removeDesktopShell() {
  delete (window as Internals).__TAURI_INTERNALS__;
}
