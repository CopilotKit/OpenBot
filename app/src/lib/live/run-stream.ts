import { Socket } from "phoenix";
import type { AgUiFrameEvent } from "./run-reply";

/**
 * Following one run of a thread on the gateway, as a member who did not start it.
 *
 * A shared conversation's Bot turn runs on the server, in a thread the conversation owns. A member
 * who has it open asks for a join token for that Bot (createConversationJoinToken with `botId`) and
 * joins the thread's topic for that one run, from the last event already drawn: `stream_mode: "run"`
 * replays what was missed and streams the rest, and nothing of the thread's other runs.
 *
 * The socket is phoenix.js's, the same one the browser extension uses. `transport` is the test seam.
 */

/** The parts of phoenix.js the follower uses. */
export type LivePush = {
  receive(
    status: "ok" | "error" | "timeout",
    callback: (response?: unknown) => void,
  ): LivePush;
};
export type LiveChannel = {
  join(timeoutMs?: number): LivePush;
  leave(): void;
  on(event: string, callback: (payload: unknown) => void): number;
  onClose(callback: () => void): void;
  /** Told why: phoenix.js says `{ source: "transport" }` for an error that is the socket's own. */
  onError(callback: (reason?: unknown) => void): void;
};
export type LiveSocket = {
  connect(): void;
  disconnect(): void;
  channel(topic: string, payload: object): LiveChannel;
  /** Told the socket's close, with the code the server closed it with. */
  onClose(callback: (event?: { code?: number }) => void): void;
  onError(callback: () => void): void;
};

/**
 * The code the server closes a member's live socket with once they are no longer in the
 * conversation (taken out, or it was deleted), with the reason CONVERSATION_NOT_FOUND.
 */
export const CONVERSATION_GONE_CLOSE_CODE = 4404;
export type SocketFactory = (
  url: string,
  params: Record<string, string>,
) => LiveSocket;

/** The gateway's own timeout, as the extension and `@copilotkit/core` use it. */
const TIMEOUT_MS = 10_000;

const phoenixSocket: SocketFactory = (url, params) => {
  const socket = new Socket(url, { params, timeout: TIMEOUT_MS, vsn: "2.0.0" });
  return {
    connect: () => socket.connect(),
    disconnect: () => socket.disconnect(),
    channel: (topic, payload) => {
      const channel = socket.channel(topic, payload as Record<string, unknown>);
      return {
        join: (timeoutMs) => channel.join(timeoutMs),
        leave: () => void channel.leave(),
        on: (event, callback) => channel.on(event, callback),
        onClose: (callback) => void channel.onClose(() => callback()),
        onError: (callback) =>
          void channel.onError((reason: unknown) => callback(reason)),
      };
    },
    onClose: (callback) => {
      socket.onClose((event: CloseEvent) => callback(event));
    },
    onError: (callback) => {
      socket.onError(() => callback());
    },
  };
};

/**
 * How a followed run ended: it finished, the socket dropped (join again), the join was refused, or
 * the person is no longer in the conversation (`gone`: never join again).
 */
export type RunEnd = "finished" | "closed" | "refused" | "gone";

/** A channel error phoenix.js raises for its socket's own drop, which the socket's callbacks say. */
function socketsOwn(reason: unknown): boolean {
  return (
    typeof reason === "object" &&
    reason !== null &&
    (reason as { source?: unknown }).source === "transport"
  );
}

/** Follow one run until it ends, the socket drops or the join is refused. Returns how to leave. */
export function followRun(input: {
  clientUrl: string;
  joinToken: string;
  topic: string;
  runId: string;
  lastEventId: string | null;
  onEvent: (event: AgUiFrameEvent) => void;
  onEnd: (why: RunEnd) => void;
  transport?: SocketFactory;
}): () => void {
  const socket = (input.transport ?? phoenixSocket)(input.clientUrl, {
    join_token: input.joinToken,
  });
  let over = false;
  let channel: LiveChannel | null = null;

  const stop = () => {
    channel?.leave();
    // phoenix.js reconnects a dropped socket with the same, spent, token: never let it.
    socket.connect = () => {};
    socket.disconnect();
  };
  /** The end, said once; whoever left on purpose is told nothing. */
  const end = (why: RunEnd) => {
    if (over) return;
    over = true;
    stop();
    input.onEnd(why);
  };

  /*
   * TAKEN OUT WHILE A REPLY STREAMS, THE SERVER CLOSES THE SOCKET WITH 4404: the person no longer
   * has the conversation, and joining again would only be refused. Said as `gone`, never `closed`,
   * so nothing joins again and the page says they no longer have access.
   */
  socket.onClose((event) =>
    end(event?.code === CONVERSATION_GONE_CLOSE_CODE ? "gone" : "closed"),
  );
  socket.onError(() => end("closed"));
  socket.connect();
  channel = socket.channel(input.topic, {
    stream_mode: "run",
    run_id: input.runId,
    last_seen_event_id: input.lastEventId,
  });
  // A channel error or close ends it here, before phoenix.js joins it again by itself with the spent
  // token; so does the gateway giving up on the run. The caller joins again with a new token.
  /*
   * Not for the socket's own drop: phoenix.js errors every channel on it first, then tells the
   * socket's close (with its code) or error callbacks in the same call, and those say how it ended.
   */
  channel.onError((reason) => {
    if (!socketsOwn(reason)) end("closed");
  });
  channel.onClose(() => end("closed"));
  channel.on("expired", () => end("closed"));
  channel.on("replay_failed", () => end("closed"));
  channel.on("ag_ui_event", (payload) => {
    if (over || !payload || typeof payload !== "object") return;
    const event = payload as AgUiFrameEvent;
    input.onEvent(event);
    if (event.type === "RUN_FINISHED" || event.type === "RUN_ERROR")
      end("finished");
  });
  channel
    .join(TIMEOUT_MS)
    .receive("error", () => end("refused"))
    .receive("timeout", () => end("closed"));

  return () => {
    if (over) return;
    over = true;
    stop();
  };
}
