/**
 * What a shared conversation's screen reads and hears, on the phone, as the web app's group conversation does
 * (app/src/lib/groups.ts, app/src/components/channels/use-*.ts):
 *
 * - its lines: the newest page, then only what is new after the newest line that can no longer change; read every
 *   second and a half only while a Bot's turn is queued, or running and not followed live, within ten minutes;
 * - who is in it, under the key the conversation screen reads them by;
 * - what its Bots wait on (listConversationWaits);
 * - each running Bot turn, followed live on the gateway, at most four at once (./run-follow.ts);
 * - who has it open (joinConversationPresence every 20 seconds, while the organization shows presence), and who is
 *   typing (sendConversationTyping at most every 3 seconds; a name shows for 6 seconds after its last frame).
 */
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { ApiError, everyPage, ORGANIZATION_ID } from "../api";
import {
  createConversationJoinToken,
  getConversationRunStatus,
  joinConversationPresence,
  leaveConversationPresence,
  listConversationMembers,
  listConversationWaits,
  sendConversationTyping,
} from "../api/generated/conversations/conversations";
import type {
  ConversationMember,
  ConversationMessage,
  ConversationWait,
} from "../api/generated/model";
import { getArtifactCollaborationSetting } from "../api/generated/organization-settings/organization-settings";
import { authClient, serverUrl } from "../auth";
import { threadReady } from "../shared-copy/live-join";
import { KINDS } from "../queries";
import { queryClient } from "../query-client";
import { clientHeaders } from "../release";
import { openNativeSocket } from "../watch-conversation";
import {
  accessLost,
  forgetLost,
  markLost,
  onLost,
  refusedAsGone,
  turnsToFollow,
  wasLost,
} from "./access";
import { type LinesPage, linesOutOfDate, readSharedLines } from "./lines-read";
import { onSharedLive, type SharedPresent } from "./live";
import { followRun, type RunEnd } from "./run-follow";
import { applyRunEvent, EMPTY_REPLY, type RunReply } from "./run-reply";

/** How many lines a read brings, as the web app's group reads them. */
export const SHARED_PAGE = 100;
/** How long after a Bot's turn began it is still read while it streams: the server ends a turn at five minutes. */
export const SHARED_STREAM_MS = 10 * 60_000;
/** At most this many running turns are followed live; the rest grow by the reads. */
export const MAX_LIVE_TURNS = 4;
/** How often the phone says it still has the conversation open. The server lets it go after 60 seconds. */
export const PRESENCE_MS = 20_000;
/** At most one "typing" from this box this often. */
export const TYPING_EVERY_MS = 3_000;
/** How long a name stays after its last frame. */
export const TYPING_SHOWN_MS = 6_000;

export const sharedKeys = {
  lines: (channelId: string) =>
    [...KINDS.conversations, channelId, "messages", null] as const,
  members: (channelId: string) =>
    [...KINDS.conversations, channelId, "members"] as const,
  waits: (channelId: string) =>
    [...KINDS.conversations, channelId, "waits"] as const,
};


/**
 * Whether a turn is owed an answer now, so the lines are read again every second and a half: a Bot's turn queued, or
 * running and not followed live, begun within {@link SHARED_STREAM_MS}. A Bot answers in a shared conversation only
 * when named, and its line is queued with the message, so a person's last line owes nothing.
 */
export function streamingReply(
  lines: readonly ConversationMessage[] | undefined,
  streamed: ReadonlySet<string>,
  now = Date.now(),
): boolean {
  return (lines ?? []).some(
    (line) =>
      ((line.status === "running" && !streamed.has(line.id)) ||
        line.status === "queued") &&
      now - Date.parse(line.createdAt ?? "") < SHARED_STREAM_MS,
  );
}

/** A conversation's request answered not found: the person was taken out of it, or it went away. */
export function goneFor(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** A background request answered not found: the lines are read again, which answers the same, and the screen says so. */
export function readAgainIfGone(channelId: string, error: unknown): void {
  if (goneFor(error))
    void queryClient.invalidateQueries({
      queryKey: sharedKeys.lines(channelId),
      exact: true,
    });
}

/**
 * Whether the person has lost the conversation (./access.ts): the socket said so, or a read of it was refused. The
 * moment it is, what the phone held of it is dropped, so nothing of it shows again from memory; a read that answers
 * later (they were added back) clears the mark.
 */
export function useAccessLost(
  channelId: string,
  reads: {
    linesError: unknown;
    /** When the lines were last read successfully (react-query's dataUpdatedAt), 0 for never. */
    linesReadAt: number;
    conversationError: unknown;
    conversationPending: boolean;
  },
): boolean {
  // When the socket said so, or 0: only a read answered after it clears it.
  const [toldAt, setToldAt] = useState(() =>
    wasLost(channelId) ? Date.now() : 0,
  );
  useEffect(() => {
    setToldAt(wasLost(channelId) ? Date.now() : 0);
    return onLost(channelId, () => setToldAt(Date.now()));
  }, [channelId]);
  useEffect(() => {
    if (toldAt && reads.linesReadAt > toldAt && !reads.linesError) {
      forgetLost(channelId);
      setToldAt(0);
    }
  }, [toldAt, reads.linesReadAt, reads.linesError, channelId]);
  const gone = accessLost({
    told: toldAt > 0,
    linesError: reads.linesError,
    conversationError: reads.conversationError,
    conversationPending: reads.conversationPending,
  });
  useEffect(() => {
    if (!gone) return;
    for (const key of [
      sharedKeys.lines(channelId),
      sharedKeys.members(channelId),
      sharedKeys.waits(channelId),
    ])
      queryClient.removeQueries({ queryKey: key, exact: true });
  }, [gone, channelId]);
  return gone;
}

/** The lines, newest first as the API answers them. */
export function useSharedLines(
  channelId: string,
  enabled: boolean,
  streamed: ReadonlySet<string>,
) {
  const streamedNow = useRef(streamed);
  streamedNow.current = streamed;
  const key = sharedKeys.lines(channelId);
  // Who is in it, under the key the screen reads them by: somebody gone reads the lines again whole.
  const members = useSharedMembers(channelId, enabled).data;
  const lines = useQuery({
    queryKey: key,
    // Somebody left, was taken out or deleted their account: the lines are read again whole (./lines-read.ts).
    queryFn: () =>
      readSharedLines(
        channelId,
        SHARED_PAGE,
        queryClient.getQueryData<LinesPage>(key),
        queryClient.getQueryData<ConversationMember[]>(
          sharedKeys.members(channelId),
        ),
      ),
    enabled,
    refetchInterval: (query) =>
      !goneFor(query.state.error) &&
      streamingReply(query.state.data?.messages, streamedNow.current)
        ? 1_500
        : false,
  });
  // The members read again show somebody gone since the lines were read: the lines are read again, whole.
  const held = lines.data;
  useEffect(() => {
    if (linesOutOfDate(held, members))
      void queryClient.invalidateQueries(
        { queryKey: sharedKeys.lines(channelId), exact: true },
        // One read at a time: a read under way already reads them whole.
        { cancelRefetch: false },
      );
  }, [members, held, channelId]);
  return lines;
}

/** Who is in the conversation, every page. The conversation screen reads them under the same key. */
export function useSharedMembers(channelId: string, enabled: boolean) {
  return useQuery({
    queryKey: sharedKeys.members(channelId),
    queryFn: (): Promise<ConversationMember[]> =>
      everyPage(
        (page) => listConversationMembers(ORGANIZATION_ID, channelId, page),
        (page) => page.members,
      ),
    enabled,
  });
}

/** What the conversation's Bots wait on, read again every second and a half while a turn streams. */
export function useSharedWaits(
  channelId: string,
  enabled: boolean,
  live: boolean,
) {
  return useQuery({
    queryKey: sharedKeys.waits(channelId),
    queryFn: async (): Promise<ConversationWait[]> =>
      (await listConversationWaits(ORGANIZATION_ID, channelId, { limit: 100 }))
        .waits,
    enabled,
    refetchInterval: live ? 1_500 : false,
  });
}

const phoneFollow: typeof followRun = (input, deps) => followRun(input, deps);
/** The phone's own socket to the thread gateway (../watch-conversation.ts), signed as a conversation's live view is. */
const followDeps = {
  open: openNativeSocket,
  accessToken: () => authClient.getAccessToken(),
  clientHeaders,
  server: serverUrl,
};

/** The waits before joining again after a join that heard nothing; past them the line is left to the reads. */
const REJOIN_MS = [2_000, 4_000];

type Stream = {
  runId: string;
  leave: () => void;
  heard: boolean;
  quiet: number;
  building: RunReply;
  caught: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

/** A replay has caught up once it holds at least what the line shows. */
const caughtUp = (building: RunReply, shown: RunReply | undefined) =>
  !shown ||
  building.ended !== null ||
  (building.text.length >= shown.text.length &&
    building.steps.length >= shown.steps.length);

export type TurnStreams = {
  /** What each followed line shows, by message id. */
  replies: ReadonlyMap<string, RunReply>;
  /** The lines whose words come live now: the reads leave them alone. */
  streamed: ReadonlySet<string>;
};

const NO_STREAMS: TurnStreams = { replies: new Map(), streamed: new Set() };

/**
 * Each running Bot turn, followed live (the web app's useSharedTurnStreams): a join token for that Bot, then its run's
 * events folded into the line. Every join replays the run from its start, so each connection folds its own reply and
 * takes the line's place once it has caught up. A dropped socket is joined again at once if it was heard since the
 * last join, otherwise after a growing wait; past {@link REJOIN_MS} the line is left to the reads.
 */
export function useSharedTurnStreams(
  channelId: string,
  lines: readonly ConversationMessage[],
  follow: typeof followRun = phoneFollow,
  /** The person lost the conversation: every follow is closed at once, mid-reply included (./access.ts). */
  gone = false,
): TurnStreams {
  const [shown, setShown] = useState<TurnStreams>(NO_STREAMS);
  const drawn = useRef(shown);
  const streams = useRef(new Map<string, Stream>());
  const gaveUp = useRef(new Set<string>());
  // Oldest first, as the web app picks them; none once the conversation is lost.
  const running = turnsToFollow(lines, gone, MAX_LIVE_TURNS);
  const runningKey = running
    .map((line) => `${line.id}\u0000${line.runId}`)
    .join("\n");
  const toFollow = useRef(running);
  toFollow.current = running;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the running lines
  useEffect(() => {
    const change = (update: (now: TurnStreams) => TurnStreams) => {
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
    const open = (line: ConversationMessage, quiet: number) => {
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
      const botId = line.botId ?? "";
      // Joined only once the Bot's thread has a run: a first turn's line is running a moment before its run begins,
      // and a token asked for then is refused (409). Not begun after every wait: the line's own reads carry it.
      threadReady(() =>
        getConversationRunStatus(ORGANIZATION_ID, channelId, { botId }),
      )
        .then((ready) => {
          if (!ready) throw new Error("This Bot's turn hasn't started yet.");
          return createConversationJoinToken(ORGANIZATION_ID, channelId, {
            botId,
          });
        })
        .then((token) => {
          if (!current()) return;
          stream.leave = follow(
            {
              token,
              runId,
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
                // Taken out mid-reply: the server closed the socket as not found. The screen lets go at once.
                if (why === "gone") {
                  streams.current.delete(id);
                  withReply(id, null);
                  markLost(channelId);
                  return;
                }
                if (why === "closed") {
                  const quietNow = stream.heard ? 0 : stream.quiet + 1;
                  if (quietNow > REJOIN_MS.length) {
                    streams.current.delete(id);
                    gaveUp.current.add(`${id}\u0000${runId}`);
                    return;
                  }
                  stream.timer = setTimeout(
                    () => {
                      if (current()) open(line, quietNow);
                    },
                    stream.heard ? 0 : (REJOIN_MS[quietNow - 1] ?? 0),
                  );
                  return;
                }
                streams.current.delete(id);
                const reply = drawn.current.replies.get(id);
                if (!reply || why === "refused") withReply(id, null);
                else if (!reply.ended)
                  withReply(id, { ...reply, ended: "finished" });
                void queryClient.invalidateQueries({
                  queryKey: sharedKeys.lines(channelId),
                });
              },
            },
            followDeps,
          );
        })
        .catch((error: unknown) => {
          if (!current()) return;
          streams.current.delete(id);
          delivering(id, false);
          withReply(id, null);
          // A token refused as not found: the person is no longer in it.
          if (refusedAsGone(error)) markLost(channelId);
        });
    };
    const wanted = new Map(toFollow.current.map((line) => [line.id, line]));
    for (const [id, stream] of [...streams.current])
      if (wanted.get(id)?.runId !== stream.runId) drop(id);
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
  }, [runningKey, channelId, follow]);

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

/**
 * Who has the conversation open, the person among them, while it is on screen and the app is in front: said as it
 * opens and every 20 seconds, and that they left as it closes or the app goes to the background. Each say answers the
 * whole list; between, a presence frame replaces it. While the organization has presence off, nothing is said.
 */
export function useSharedPresence(
  channelId: string,
  enabled: boolean,
): SharedPresent[] {
  const setting = useQuery({
    queryKey: ["artifact-collaboration-setting"],
    queryFn: () => getArtifactCollaborationSetting(ORGANIZATION_ID),
    staleTime: 60_000,
    enabled,
  });
  const on = enabled && setting.data?.presence === true;
  const [present, setPresent] = useState<SharedPresent[]>([]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    let inFront = AppState.currentState === "active";
    const say = async () => {
      if (!inFront) return;
      try {
        const now = await joinConversationPresence(ORGANIZATION_ID, channelId);
        if (live)
          setPresent(
            now.people.map(({ personId, name }) => ({ personId, name })),
          );
      } catch (error) {
        readAgainIfGone(channelId, error);
      }
    };
    const leave = () =>
      void leaveConversationPresence(ORGANIZATION_ID, channelId).catch(
        () => undefined,
      );
    void say();
    const timer = setInterval(() => void say(), PRESENCE_MS);
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active" && !inFront) {
        inFront = true;
        void say();
      } else if (state === "background" && inFront) {
        inFront = false;
        leave();
      }
    });
    const stopFrames = onSharedLive(channelId, (frame) => {
      if (frame.kind === "presence") setPresent(frame.present);
    });
    return () => {
      live = false;
      clearInterval(timer);
      app.remove();
      stopFrames();
      leave();
      setPresent([]);
    };
  }, [channelId, on]);
  return on ? present : [];
}

/** Say the person is typing; called on every change of their words, sent at most every 3 seconds. */
export function useSayTyping(
  channelId: string,
  now: () => number = Date.now,
): () => void {
  const last = useRef<number | null>(null);
  const clock = useRef(now);
  clock.current = now;
  return useCallback(() => {
    const at = clock.current();
    if (last.current !== null && at - last.current < TYPING_EVERY_MS) return;
    last.current = at;
    sendConversationTyping(ORGANIZATION_ID, channelId).catch((error: unknown) =>
      readAgainIfGone(channelId, error),
    );
  }, [channelId]);
}

/** The names of the others typing now, in the order they started, never the reader's. */
export function useWhoIsTyping(
  channelId: string,
  me: string | undefined,
  now: () => number = Date.now,
): string[] {
  const clock = useRef(now);
  clock.current = now;
  const [typing, setTyping] = useState<
    ReadonlyMap<string, { name: string; at: number }>
  >(() => new Map());
  useEffect(() => {
    setTyping(new Map());
    return onSharedLive(channelId, (frame) => {
      if (frame.kind !== "typing" || frame.personId === me) return;
      setTyping((current) => {
        const next = new Map(current);
        next.set(frame.personId, { name: frame.name, at: clock.current() });
        return next;
      });
    });
  }, [channelId, me]);
  const anyone = typing.size > 0;
  useEffect(() => {
    if (!anyone) return;
    const timer = setInterval(() => {
      setTyping((current) => {
        const at = clock.current();
        const fresh = [...current].filter(
          ([, one]) => at - one.at < TYPING_SHOWN_MS,
        );
        return fresh.length === current.size ? current : new Map(fresh);
      });
    }, 1_000);
    return () => clearInterval(timer);
  }, [anyone]);
  return [...typing.values()].map((one) => one.name);
}
