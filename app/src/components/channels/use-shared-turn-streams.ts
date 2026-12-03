import { useMutation, useQueryClient } from "@tanstack/react-query";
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
 * has the conversation open follows each running line by its run (`runId`, from the line itself):
 * a join token for that Bot, then the run's events from the last one drawn. The words and steps grow
 * as they come; the saved line replaces them once the turn ends and the transcript is read again.
 *
 * AT MOST FOUR AT ONCE, oldest first: each is a socket. The rest grow by the transcript's refresh, as
 * every turn did before.
 *
 * A dropped socket is joined again with a new token, from the last event drawn, for as long as the
 * line is running. A refused join, or a run that has ended, is left to the refresh and the turn
 * frame.
 */

export const MAX_LIVE_TURNS = 4;

/** How the page follows a run; a test gives its own fake gateway. */
export const FollowRunContext = createContext<typeof followRun>(followRun);

/** After a drop with nothing heard since the last join, the wait before joining again. */
const REJOIN_QUIET_MS = 2_000;

type Stream = {
  runId: string;
  leave: () => void;
  /** Words or steps came since the last join. */
  heard: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

/** A gateway address the server gave as a path is on the API's own origin. */
const gatewayUrl = (clientUrl: string) =>
  clientUrl.startsWith("/") ? socketUrl(clientUrl) : clientUrl;

export function useSharedTurnStreams(
  channelId: string,
  messages: readonly GroupMessage[],
  options: { follow?: typeof followRun } = {},
): ReadonlyMap<string, RunReply> {
  const fromContext = useContext(FollowRunContext);
  const follow = options.follow ?? fromContext;
  const queryClient = useQueryClient();
  const { mutateAsync: join } = useMutation(
    joinSharedTurnMutationOptions(channelId),
  );
  const [replies, setReplies] = useState<ReadonlyMap<string, RunReply>>(
    () => new Map(),
  );
  const drawn = useRef(replies);
  const streams = useRef(new Map<string, Stream>());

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
    const change = (
      update: (
        now: ReadonlyMap<string, RunReply>,
      ) => ReadonlyMap<string, RunReply>,
    ) => {
      drawn.current = update(drawn.current);
      setReplies(drawn.current);
    };
    const drop = (id: string) => {
      const stream = streams.current.get(id);
      if (!stream) return;
      clearTimeout(stream.timer);
      stream.leave();
      streams.current.delete(id);
    };

    const open = (line: GroupMessage, from: string | null) => {
      const id = line.id;
      const runId = line.runId ?? "";
      const stream: Stream = { runId, leave: () => {}, heard: false };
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
            lastEventId: from,
            onEvent: (event) => {
              if (!current()) return;
              stream.heard = true;
              change((now) =>
                new Map(now).set(
                  id,
                  applyRunEvent(now.get(id) ?? EMPTY_REPLY, event),
                ),
              );
            },
            onEnd: (why: RunEnd) => {
              if (!current()) return;
              if (why === "closed") {
                const last = drawn.current.get(id)?.lastEventId ?? null;
                stream.timer = setTimeout(
                  () => {
                    if (current()) open(line, last);
                  },
                  stream.heard ? 0 : REJOIN_QUIET_MS,
                );
                return;
              }
              // Ended or refused: the transcript's next read says how the turn stands.
              streams.current.delete(id);
              change((now) => {
                const reply = now.get(id);
                if (!reply || why === "refused") {
                  const without = new Map(now);
                  without.delete(id);
                  return without;
                }
                return reply.ended
                  ? now
                  : new Map(now).set(id, { ...reply, ended: "finished" });
              });
              void queryClient.invalidateQueries({
                queryKey: groupKeys.detail(channelId),
              });
            },
          });
        })
        .catch(() => {
          // No token: this turn grows by the refresh instead.
          if (!current()) return;
          streams.current.delete(id);
          change((now) => {
            const without = new Map(now);
            without.delete(id);
            return without;
          });
        });
      // Followed from now: the refresh stops reading it for its words.
      change((now) => (now.has(id) ? now : new Map(now).set(id, EMPTY_REPLY)));
    };

    const wanted = new Map(toFollow.current.map((line) => [line.id, line]));
    for (const [id, stream] of [...streams.current])
      if (wanted.get(id)?.runId !== stream.runId) drop(id);
    // A line no longer running draws as saved: what was streamed for it goes.
    const stale = [...drawn.current.keys()].filter(
      (id) => !wanted.has(id) && !streams.current.has(id),
    );
    if (stale.length)
      change((now) => {
        const without = new Map(now);
        for (const id of stale) without.delete(id);
        return without;
      });
    for (const line of wanted.values())
      if (!streams.current.has(line.id) && !drawn.current.get(line.id)?.ended)
        open(line, null);
  }, [runningKey, channelId, follow, join, queryClient]);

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

  return replies;
}

/** The lines whose words come live now: the transcript's refresh leaves them alone. */
export function streamedLines(
  replies: ReadonlyMap<string, RunReply>,
): ReadonlySet<string> {
  return new Set(
    [...replies].filter(([, reply]) => !reply.ended).map(([id]) => id),
  );
}
