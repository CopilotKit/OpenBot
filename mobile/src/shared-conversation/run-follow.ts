/**
 * Following one Bot's run in a shared conversation, as a member who did not start it: the web app's way
 * (app/src/lib/live/run-stream.ts), over the phone's own WebSocket.
 *
 * The turn runs on the server, in a thread the conversation owns. A member who has it open asks for a join token for
 * that Bot (createConversationJoinToken with `botId`) and joins the thread's topic for that one run: `stream_mode:
 * "run"` replays the run from its start and streams the rest, and nothing of the thread's other runs. The socket
 * speaks Phoenix Channels v2, every frame `[join ref, ref, topic, event, payload]`, as ../live-thread.ts does.
 *
 * It ends once: the run finished (`finished`), the join was refused (`refused`), or the socket or the topic dropped
 * (`closed`), when the caller may join again with a new token. Everything it reaches the phone through is handed in.
 */
import type { ConversationJoinToken } from "../api/generated/model";
import { socketAddress } from "../live-thread";
import type { RunEvent } from "./run-reply";

/**
 * `gone`: the server closed the socket because the person is no longer in the conversation (close code 4404,
 * CONVERSATION_NOT_FOUND): taken out mid-reply. Never joined again.
 */
export type RunEnd = "finished" | "closed" | "refused" | "gone";

/** The close code the server ends a removed person's thread socket with. */
export const CLOSED_AS_GONE = 4404;

/** The part of a socket used here. React Native's WebSocket is one. */
export type RunSocket = {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((message: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
};

export type RunFollowDeps = {
  open(url: string, headers: Record<string, string>): RunSocket;
  accessToken(): Promise<string | null>;
  clientHeaders(): Record<string, string>;
  /** The API's address. */
  server: string;
};

/** The gateway's own heartbeat. */
const HEARTBEAT_MS = 25_000;

type Frame = [string | null, string | null, string, string, unknown];

function parse(data: unknown): Frame | undefined {
  if (typeof data !== "string") return undefined;
  try {
    const frame: unknown = JSON.parse(data);
    return Array.isArray(frame) && frame.length === 5
      ? (frame as Frame)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Follow one run until it ends. Returns how to leave; leaving says nothing to `onEnd`. */
export function followRun(
  input: {
    token: ConversationJoinToken;
    runId: string;
    onEvent: (event: RunEvent) => void;
    onEnd: (why: RunEnd) => void;
  },
  deps: RunFollowDeps,
): () => void {
  let over = false;
  let socket: RunSocket | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (beat) clearInterval(beat);
    beat = undefined;
    const open = socket;
    socket = undefined;
    if (open) {
      open.onopen = open.onmessage = open.onerror = open.onclose = null;
      try {
        open.close();
      } catch {}
    }
  };
  const end = (why: RunEnd) => {
    if (over) return;
    over = true;
    stop();
    input.onEnd(why);
  };
  const { url, ours } = socketAddress(input.token, deps.server);
  const topic = input.token.realtime.topic;
  void (async () => {
    const bearer = ours ? await deps.accessToken().catch(() => null) : null;
    if (over) return;
    const headers: Record<string, string> = { ...deps.clientHeaders() };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    let opened: RunSocket;
    try {
      opened = deps.open(url, headers);
    } catch {
      end("closed");
      return;
    }
    socket = opened;
    let ref = 0;
    const joinRef = String(++ref);
    const send = (frame: Frame) => {
      try {
        opened.send(JSON.stringify(frame));
      } catch {}
    };
    opened.onopen = () => {
      send([
        joinRef,
        joinRef,
        topic,
        "phx_join",
        { stream_mode: "run", run_id: input.runId, last_seen_event_id: null },
      ]);
      beat = setInterval(
        () => send([null, String(++ref), "phoenix", "heartbeat", {}]),
        HEARTBEAT_MS,
      );
    };
    opened.onmessage = (message) => {
      const frame = parse(message.data);
      if (!frame || frame[2] !== topic) return;
      const [, , , event, payload] = frame;
      if (event === "phx_reply") {
        if ((payload as { status?: string } | null)?.status === "error")
          end("refused");
        return;
      }
      if (event === "ag_ui_event") {
        // Any object is handed on, as the web app's follower hands it on (app/src/lib/live/run-stream.ts): the fold
        // (./run-reply.ts) reads what it knows by its type and leaves the rest, so this never decides for it.
        if (over || !payload || typeof payload !== "object") return;
        const live = payload as RunEvent;
        input.onEvent(live);
        if (live.type === "RUN_FINISHED" || live.type === "RUN_ERROR")
          end("finished");
        return;
      }
      if (
        event === "expired" ||
        event === "replay_failed" ||
        event === "phx_error" ||
        event === "phx_close"
      )
        end("closed");
    };
    opened.onerror = () => end("closed");
    opened.onclose = (event) =>
      end(event?.code === CLOSED_AS_GONE ? "gone" : "closed");
  })();
  return () => {
    if (over) return;
    over = true;
    stop();
  };
}
