import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ClientError } from "@/lib/client";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  type GroupMessage,
  groupKeys,
  joinSharedTurnMutationOptions,
} from "@/lib/groups";
import {
  applyRunEvent,
  EMPTY_REPLY,
  type RunReply,
} from "@/lib/live/run-reply";
import { followRun, type RunEnd } from "@/lib/live/run-stream";
import { socketUrl } from "@/lib/socket-url";

/**
 * A shared conversation's running Bot turns, followed live on the gateway.
 *
 * Each turn runs on the server, in the thread the conversation has with that Bot. Every member who
 * has the conversation open follows each running line by its run (`runId`, from the line itself): a
 * join token for that Bot, then the run's events. The words and steps grow as they come; the saved
 * line replaces them once the turn ends and the transcript is read again.
 *
 * AT MOST FOUR AT ONCE, oldest first: each is a socket. The rest grow by the transcript's refresh, as
 * every turn did before.
 *
 * EVERY JOIN REPLAYS THE RUN FROM ITS START: the gateway does so in `run` mode whatever the last
 * event drawn was, and compacts the replay (a message's words as one event, under an id never seen).
 * So each connection builds its own reply from nothing, and takes the line's place once it has
 * caught up with what was drawn; no word is drawn twice.
 *
 * A line counts as streamed (the refresh leaves it alone) only while its connection is delivering:
 * from its first event to a drop. A dropped socket is joined again with a new token, at once if it
 * had been heard since the last join, otherwise after a growing wait; after three joins in a row that
 * heard nothing the line is left to the refresh. A refused join, or a run that has ended, is left to
 * the refresh and the turn frame.
 */

export const MAX_LIVE_TURNS = 4;

/** How the page follows a run; a test gives its own fake gateway. */
export const FollowRunContext = createContext<typeof followRun>(followRun);

/**
 * The waits before joining again after a join that heard nothing, one per try; a join that hears
 * nothing once they are spent leaves the line to the refresh. A test gives shorter ones.
 */
export const RejoinWaitsContext = createContext<readonly number[]>([
  2_000, 4_000,
]);

type Stream = {
  runId: string;
  leave: () => void;
  /** Words or steps came since the last join. */
  heard: boolean;
  /** Joins in a row that heard nothing. */
  quiet: number;
  /** This connection's own reply, from the run's start. */
  building: RunReply;
  /** It has caught up with what the line showed, and draws it now. */
  caught: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

/** A gateway address the server gave as a path is on the API's own origin. */
const gatewayUrl = (clientUrl: string) =>
  clientUrl.startsWith("/") ? socketUrl(clientUrl) : clientUrl;

/**
 * A replay has caught up once it holds at least what the line shows: its words, and every step drawn
 * with as much of its arguments, and its answer once it had one. Taken over sooner, a chart drawn
 * from a step's whole arguments went back to a half-drawn one while the replay's arguments came in.
 */
export const caughtUp = (building: RunReply, shown: RunReply | undefined) =>
  !shown ||
  building.ended !== null ||
  (building.text.length >= shown.text.length &&
    building.steps.length >= shown.steps.length &&
    shown.steps.every((step) => {
      const rebuilt = building.steps.find((one) => one.id === step.id);
      return (
        rebuilt !== undefined &&
        rebuilt.arguments.length >= step.arguments.length &&
        (step.result === undefined || rebuilt.result !== undefined)
      );
    }));

export type SharedTurnStreams = {
  /** What each followed line shows, by message id. */
  replies: ReadonlyMap<string, RunReply>;
  /** The lines whose words come live now: the transcript's refresh leaves them alone. */
  streamed: ReadonlySet<string>;
  /**
   * The server closed a followed run's socket because this person is no longer in the
   * conversation (`gone`): every stream is left and none is joined again. The page shows that
   * they no longer have access, without waiting for its next read.
   */
  gone?: true;
};

export function useSharedTurnStreams(
  channelId: string,
  messages: readonly GroupMessage[],
  options: { follow?: typeof followRun } = {},
): SharedTurnStreams {
  const fromContext = useContext(FollowRunContext);
  const follow = options.follow ?? fromContext;
  const waits = useContext(RejoinWaitsContext);
  const queryClient = useQueryClient();
  const { mutateAsync: join } = useMutation(
    joinSharedTurnMutationOptions(channelId),
  );
  const [shown, setShown] = useState<SharedTurnStreams>(() => ({
    replies: new Map(),
    streamed: new Set(),
  }));
  const drawn = useRef(shown);
  const streams = useRef(new Map<string, Stream>());
  /** Lines given up on, by message and run: not joined again. */
  const gaveUp = useRef(new Set<string>());
  /** The server said this person is no longer in the conversation: nothing is followed again. */
  const closedForGood = useRef(false);

  const running = messages
    .filter(
      (message) =>
        message.status === "running" && message.runId && message.agentId,
    )
    .slice(0, MAX_LIVE_TURNS);
  const runningKey = running
    .map((message) => `${message.id}\u0000${message.runId}`)
    .join("\n");

  // The lines to follow change only when `runningKey` does; the effect reads them from this.
  const toFollow = useRef(running);
  toFollow.current = running;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the running lines, so a refetch with the same runs follows nothing again
  useEffect(() => {
    const change = (update: (now: SharedTurnStreams) => SharedTurnStreams) => {
      drawn.current = update(drawn.current);
      setShown(drawn.current);
    };
    const withReply = (id: string, reply: RunReply | null) =>
      change((now) => {
        const replies = new Map(now.replies);
        if (reply) replies.set(id, reply);
        else replies.delete(id);
        return { ...now, replies };
      });
    const delivering = (id: string, yes: boolean) =>
      change((now) => {
        if (now.streamed.has(id) === yes) return now;
        const streamed = new Set(now.streamed);
        if (yes) streamed.add(id);
        else streamed.delete(id);
        return { ...now, streamed };
      });
    const drop = (id: string) => {
      const stream = streams.current.get(id);
      if (!stream) return;
      clearTimeout(stream.timer);
      stream.leave();
      streams.current.delete(id);
      delivering(id, false);
    };

    /**
     * No longer in the conversation (a 4404 close, or a join token refused with 404): leave every
     * run, join none again, and say so. `ended` has already left on its own.
     */
    const leaveForGood = (ended: Stream) => {
      for (const followed of streams.current.values()) {
        clearTimeout(followed.timer);
        if (followed !== ended) followed.leave();
      }
      streams.current.clear();
      closedForGood.current = true;
      change(() => ({ replies: new Map(), streamed: new Set(), gone: true }));
      void queryClient.invalidateQueries({
        queryKey: groupKeys.detail(channelId),
      });
    };

    const open = (line: GroupMessage, quiet: number) => {
      const id = line.id;
      const runId = line.runId ?? "";
      const stream: Stream = {
        runId,
        leave: () => {},
        heard: false,
        quiet,
        building: EMPTY_REPLY,
        caught: false,
      };
      streams.current.set(id, stream);
      const current = () => streams.current.get(id) === stream;
      join(line.agentId ?? "")
        .then((token) => {
          if (!current()) return;
          stream.leave = follow({
            clientUrl: gatewayUrl(token.clientUrl),
            joinToken: token.joinToken,
            topic: token.topic,
            runId,
            // The gateway replays a run from its start anyway: this connection builds from nothing.
            lastEventId: null,
            onEvent: (event) => {
              if (!current()) return;
              stream.heard = true;
              stream.building = applyRunEvent(stream.building, event);
              if (
                !stream.caught &&
                caughtUp(stream.building, drawn.current.replies.get(id))
              )
                stream.caught = true;
              if (stream.caught) withReply(id, stream.building);
              delivering(id, true);
            },
            onEnd: (why: RunEnd) => {
              if (!current()) return;
              delivering(id, false);
              if (why === "gone") {
                leaveForGood(stream);
                return;
              }
              if (why === "closed") {
                const quietNow = stream.heard ? 0 : stream.quiet + 1;
                if (quietNow > waits.length) {
                  // Nothing heard from several joins: the refresh carries this turn now.
                  streams.current.delete(id);
                  gaveUp.current.add(`${id}\u0000${runId}`);
                  return;
                }
                stream.timer = setTimeout(
                  () => {
                    if (current()) open(line, quietNow);
                  },
                  stream.heard ? 0 : (waits[quietNow - 1] ?? 0),
                );
                return;
              }
              // Ended or refused: the transcript's next read says how the turn stands.
              streams.current.delete(id);
              const reply = drawn.current.replies.get(id);
              if (!reply || why === "refused") withReply(id, null);
              else if (!reply.ended)
                withReply(id, { ...reply, ended: "finished" });
              void queryClient.invalidateQueries({
                queryKey: groupKeys.detail(channelId),
              });
            },
          });
        })
        .catch((error: unknown) => {
          if (!current()) return;
          // The server no longer has this person in the conversation: the same as a 4404 close.
          if (error instanceof ClientError && error.status === 404) {
            leaveForGood(stream);
            return;
          }
          // No token: this turn grows by the refresh instead.
          streams.current.delete(id);
          delivering(id, false);
          withReply(id, null);
        });
    };

    if (closedForGood.current) return;
    const wanted = new Map(toFollow.current.map((line) => [line.id, line]));
    for (const [id, stream] of [...streams.current])
      if (wanted.get(id)?.runId !== stream.runId) drop(id);
    // A line no longer running draws as saved: what was streamed for it goes.
    const stale = [...drawn.current.replies.keys()].filter(
      (id) => !wanted.has(id) && !streams.current.has(id),
    );
    if (stale.length)
      change((now) => {
        const replies = new Map(now.replies);
        const streamed = new Set(now.streamed);
        for (const id of stale) {
          replies.delete(id);
          streamed.delete(id);
        }
        return { replies, streamed };
      });
    for (const line of wanted.values())
      if (
        !streams.current.has(line.id) &&
        !drawn.current.replies.get(line.id)?.ended &&
        !gaveUp.current.has(`${line.id}\u0000${line.runId}`)
      )
        open(line, 0);
  }, [runningKey, channelId, follow, join, queryClient, waits]);

  // Leaving the conversation leaves every run.
  useEffect(
    () => () => {
      for (const stream of streams.current.values()) {
        clearTimeout(stream.timer);
        stream.leave();
      }
      streams.current.clear();
    },
    [],
  );

  return shown;
}
