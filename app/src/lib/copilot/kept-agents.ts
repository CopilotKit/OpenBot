import { EventType } from "@ag-ui/core";
import {
  type AbstractAgent,
  type CopilotKitCore,
  type UseAgentUpdate,
  useAgent,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { LRUCache } from "lru-cache";
import { useEffect, useRef, useState } from "react";
import { type Observable, tap } from "rxjs";
import { redrawFrom, watchRedraws } from "@/lib/copilot/redrawn-thread";
import { rebuildsReplayedMessages } from "@/lib/copilot/replay-rebuilds";
import { snapshotsKeepNewer } from "@/lib/copilot/snapshot-removed";
import { followLastRun } from "@/lib/copilot/stopped-turn";
import {
  onOrganizationChange,
  useCurrentOrganizationId,
} from "@/lib/organizations/current";
import { keptByThePage } from "@/lib/page-memory";

/**
 * One agent per conversation, kept while the person goes elsewhere, so coming back joins its thread
 * from where it left off.
 *
 * Opening a conversation joins its thread, and the gateway replays the thread's events to the agent
 * that joins. The agent remembers the last event it was sent (`lastSeenEventId` in the SDK's
 * Intelligence agent), and a join that names it is sent only what came after. But a conversation
 * was given a new agent every time it was opened (`useAgent` registers one when it mounts and lets
 * it go when it unmounts), and a new agent remembers nothing, so every return replayed every run of
 * the thread from the start: about 42 KB a run, megabytes for a long conversation, on every click
 * back to it. Kept here, the agent that comes back is the one that left, with its messages and its
 * place in the thread, and the join sends only what is new.
 *
 * The same for every Bot: built-in or connected over AG-UI, a conversation's agent is the SDK's
 * proxy to the runtime, and this keeps that proxy, nothing of the Bot's own.
 *
 * Kept by person, organization, Bot and thread, and in memory only: a reload starts with none.
 * Signing out or working in another organization lets them all go.
 */

/** How many conversations keep their agent. Opening one more lets go of the one opened longest ago. */
export const KEPT_AGENTS = 20;

/** The SDK's core, which registers a conversation's agent under the conversation's local id. */
type Core = Pick<CopilotKitCore, "agents" | "registerProxiedAgent">;

/** The last run each kept agent heard, from the moment it was made. */
type RunStory = ReturnType<typeof followLastRun>;

type Kept = {
  core: Core;
  /** The local id the agent is registered under (`channelAgentId`). */
  agentId: string;
  agent: AbstractAgent;
  story: RunStory;
  /** Stops `resumesFromWhatItHas` and `rebuildsReplayedMessages`. */
  stopGuard: () => void;
  unregister: () => void;
};

/**
 * Where an event sits in its run, as the gateway numbers it: as the SDK reads it for its cursor, and
 * the id the store keeps it under, when it has one.
 */
function positionOf(
  event: unknown,
): { runId: string; seq: number; id: string | null } | null {
  if (typeof event !== "object" || event === null) return null;
  const fields = event as {
    run_id?: unknown;
    runId?: unknown;
    metadata?: { cpki_event_seq?: unknown; cpki_event_id?: unknown } | null;
  };
  const runId = fields.run_id ?? fields.runId;
  const seq = fields.metadata?.cpki_event_seq;
  const id = fields.metadata?.cpki_event_id;
  if (typeof runId !== "string" || runId === "") return null;
  if (typeof seq !== "number" || !Number.isFinite(seq)) return null;
  return { runId, seq, id: typeof id === "string" && id ? id : null };
}

/** Kept agents whose last join was told the gateway could not find where it left off. */
const cursorLost = new WeakSet<AbstractAgent>();

/** A `replay_complete` saying the gateway could not find the join's `last_seen_event_id`. */
function saysCursorNotFound(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const fields = payload as { cursorFound?: unknown; cursor_found?: unknown };
  return fields.cursorFound === false || fields.cursor_found === false;
}

/**
 * HEARD WHEN THE GATEWAY CANNOT FIND THE PLACE. A kept agent joins naming where it left off, and a
 * gateway that cannot find that event says so on its `replay_complete` (`cursorFound: false`,
 * Intelligence #2594) and sends nothing more of the past. What the agent holds may then be out of
 * date in ways no later event corrects, so the join is ended there (`detachActiveRun`) and
 * `joinKept` starts the conversation again from a join that names no place.
 *
 * The SDK (1.88) hands that payload to no subscriber, and its Intelligence delegate is private,
 * built by the proxy the first time it joins. So the proxy's own delegate-maker is wrapped, for this
 * agent only, and the delegate it builds reports a `replay_complete` that says so. Nothing is
 * changed in what it delivers. A gateway without #2594 says nothing of the kind, and nothing
 * changes. Should the SDK rename what is wrapped here, the agent simply joins as before, and
 * kept-agents.test.ts fails in every test run, naming what is gone, as conversation-resume.test.tsx
 * does in the browser.
 */
function hearsCursorLost(agent: AbstractAgent): void {
  const proxy = agent as unknown as { createIntelligenceDelegate?: unknown };
  const make = proxy.createIntelligenceDelegate;
  if (typeof make !== "function") return;
  proxy.createIntelligenceDelegate = function (this: unknown) {
    const delegate = make.call(this) as { observeChannelEvent$?: unknown };
    const observe = delegate.observeChannelEvent$;
    if (typeof observe === "function")
      delegate.observeChannelEvent$ = function (
        this: unknown,
        channel: unknown,
        name: string,
      ) {
        const heard = observe.call(this, channel, name) as Observable<unknown>;
        if (name !== "replay_complete") return heard;
        return heard.pipe(
          tap((payload) => {
            if (!saysCursorNotFound(payload)) return;
            cursorLost.add(agent);
            // Nothing more of the past is coming on this join: end it, and join again from nothing.
            void agent.detachActiveRun();
          }),
        );
      };
    return delegate;
  };
}

/**
 * `copilotkit.connectAgent` for a conversation's agent, joined again from the thread's start when
 * the gateway could not find where a kept agent left off (`hearsCursorLost`): its place forgotten,
 * and every event replayed.
 *
 * WHAT IT SHOWS STAYS ON THE SCREEN WHILE THAT REPLAY COMES IN. It used to be emptied first and
 * drawn again as the replay arrived, so the person watched the turn go back to where it was minutes
 * earlier and catch up. FOUND ON CANDIDATE 5 (GD51-claude, 12 Dec 2026): right after six approvals,
 * the page showed "plan 1 of 4" and "Read each transcript" in progress, the cards gone and
 * "Thinking", for about twenty seconds while the posts were already landing in Slack. The store
 * writes a run's events behind its live stream, so a place the page heard live may not be in it
 * yet. Each replayed event the agent already heard is passed over (`resumesFromWhatItHas`), and the
 * view is drawn again from the replay only when the thread was stored again under other ids.
 */
export async function joinKept(
  copilotkit: {
    connectAgent: (input: { agent: AbstractAgent }) => Promise<unknown>;
  },
  agent: AbstractAgent,
): Promise<unknown> {
  joins.set(agent, (joins.get(agent) ?? 0) + 1);
  try {
    cursorLost.delete(agent);
    const joined = await copilotkit.connectAgent({ agent });
    if (!cursorLost.has(agent)) return joined;
    cursorLost.delete(agent);
    const forget = (agent as { clearReplayCursor?: unknown }).clearReplayCursor;
    if (typeof forget === "function" && agent.threadId)
      forget.call(agent, agent.threadId);
    return await copilotkit.connectAgent({ agent });
  } finally {
    const left = (joins.get(agent) ?? 1) - 1;
    if (left > 0) joins.set(agent, left);
    else {
      joins.delete(agent);
      for (const resolve of joinsOver.get(agent) ?? []) resolve();
      joinsOver.delete(agent);
    }
  }
}

/** How many joins of `joinKept` each agent has going. */
const joins = new WeakMap<AbstractAgent, number>();
/** Who is waiting for an agent's joins to be over. */
const joinsOver = new WeakMap<AbstractAgent, (() => void)[]>();

/** Settles once `agent` has no join of `joinKept` going: at once when it has none. */
export function joinsEnded(agent: AbstractAgent): Promise<void> {
  if ((joins.get(agent) ?? 0) === 0) return Promise.resolve();
  return new Promise((resolve) => {
    joinsOver.set(agent, [...(joinsOver.get(agent) ?? []), resolve]);
  });
}

/**
 * Whether `agent` is joined to its thread right now, and running only because of that join: the
 * thread's run streaming in, as it was when the conversation was left. Such an agent is live, and
 * a screen that takes it back draws what it holds as it goes on, which is the conversation as it
 * is. Not a run of a turn: see `useKeptAgent`.
 */
export function liveJoin(agent: AbstractAgent): boolean {
  return agent.isRunning && (joins.get(agent) ?? 0) > 0;
}

/**
 * A JOIN RESUMES FROM THE NEWEST EVENT THE AGENT HAS, NEVER DRAWING OLDER STATE OVER NEWER.
 *
 * A kept agent's join names where it left off, and the gateway sends what came after. A gateway that
 * does not know that place (one that has forgotten it, one older than resuming, or a store that has
 * not yet written the event the page heard live) replays from further back instead. Replayed onto
 * the messages the agent already holds, every reply it had came out twice; and emptied and built
 * again from the replay, as it was until candidate 5, the person watched the turn go back minutes
 * and catch up (`joinKept`).
 *
 * So every event the agent has heard is remembered by its run and its place in the run (the
 * numbering the SDK uses for its cursor) with the id the store keeps it under, and a replayed event
 * the agent already heard is passed over: what it drew is on the screen. Events the agent never
 * heard are drawn as they come. As the AI SDK resumes a stream from where the client is
 * (ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams), and as the SDK's own Intelligence agent drops an
 * event its connection already delivered, across joins here.
 *
 * ONE KIND OF REPLAY IS DRAWN AGAIN FROM ITS START: a thread stored again under other ids (the store
 * rewrote it while the person was away). The first replayed event at a place the agent heard under
 * another id empties the agent there, and the replay builds the conversation again, as the thread
 * holds it now. Off screen: the screen keeps what it showed until the agent has caught up with it
 * (`redrawn-thread.ts`).
 */
function resumesFromWhatItHas(agent: AbstractAgent): () => void {
  /** By run, each place heard and the id it was heard under (null when it had none). */
  const heard = new Map<string, Map<number, string | null>>();
  /*
   * A JOIN OVER PLAIN HTTP OPENS ON AN EMPTY HISTORY. The SDK's proxy starts each such join with an
   * empty MESSAGES_SNAPSHOT and STATE_SNAPSHOT (`#connectViaHttp`), since that join replays the whole
   * thread. Held back while the agent has a conversation: the replay that follows is passed over
   * where the agent heard it, and only a replay of events it cannot place (a Bot's events with no
   * numbering) empties it first and is drawn from the start, as before.
   */
  let emptied = false;
  const subscription = agent.subscribe({
    onEvent: ({ event, messages }) => {
      const at = positionOf(event);
      if (at === null) {
        const { type } = event as { type?: unknown };
        if (
          type === EventType.MESSAGES_SNAPSHOT &&
          (event as { messages?: unknown[] }).messages?.length === 0 &&
          messages.length > 0
        ) {
          emptied = true;
          return { stopPropagation: true };
        }
        if (!emptied) return;
        const snapshot = (event as { snapshot?: unknown }).snapshot;
        if (
          type === EventType.STATE_SNAPSHOT &&
          snapshot &&
          typeof snapshot === "object" &&
          Object.keys(snapshot).length === 0
        )
          return { stopPropagation: true };
        emptied = false;
        // Drawn again off screen: the screen keeps what it shows until this catches up.
        redrawFrom(agent, messages);
        return { messages: [], state: {} };
      }
      emptied = false;
      const run = heard.get(at.runId);
      if (run?.has(at.seq)) {
        const was = run.get(at.seq) ?? null;
        // Heard already: the screen has it.
        if (was === at.id || was === null || at.id === null)
          return { stopPropagation: true };
        // The thread stored again under other ids: drawn again from here, as the store holds it.
        heard.clear();
        heard.set(at.runId, new Map([[at.seq, at.id]]));
        redrawFrom(agent, messages);
        return { messages: [], state: {} };
      }
      if (run) run.set(at.seq, at.id);
      else heard.set(at.runId, new Map([[at.seq, at.id]]));
    },
  });
  return () => subscription.unsubscribe();
}

export type KeptAgentKey = {
  person: string | undefined;
  organization: string | undefined;
  /** The Bot, as the runtime knows it. */
  runtimeAgentId: string;
  threadId: string;
};

function keyOf(key: KeptAgentKey): string {
  return JSON.stringify([
    key.person ?? "",
    key.organization ?? "",
    key.runtimeAgentId,
    key.threadId,
  ]);
}

/**
 * Letting an agent go takes it out of the SDK's registry, as a conversation leaving the screen
 * always did. A run it is in the middle of goes on, as it did then.
 */
const kept = new LRUCache<string, Kept>({
  max: KEPT_AGENTS,
  dispose: (entry) => {
    entry.story.stop();
    entry.stopGuard();
    entry.unregister();
  },
});
const stories = new WeakMap<AbstractAgent, RunStory>();
/** The person the kept agents are for: another person's are never handed out. */
let keptFor: string | undefined;
/**
 * Which sign-in and organization the kept agents are for: a new one each time they are all let go.
 * A conversation still on screen when that happens (signing out empties this, then goes to the
 * sign-in screen, which is what closes the conversation) is drawn again before it closes, and must
 * not keep a new agent for a person who has left or an organization no longer worked in. So a
 * conversation keeps only into the era it opened in (as `kept-transcripts.ts` does).
 */
let era = 0;

/** The current era, read by a conversation as it opens. */
export function agentEra(): number {
  return era;
}

/**
 * The agent for this conversation: the one kept from the last time it was open, or a new one,
 * registered under `agentId` and kept from now on.
 *
 * `fresh` asks for a new one even when one is kept, letting the kept one go: for an agent still
 * carrying a turn started on a screen that has closed, which goes on with it (see `ChannelChat`).
 */
export function keptAgent(
  core: Core,
  key: KeptAgentKey,
  agentId: string,
  { fresh = false }: { fresh?: boolean } = {},
): AbstractAgent {
  // Another person's, never this one's. A person only now known is not another person.
  if (
    key.person !== undefined &&
    keptFor !== undefined &&
    key.person !== keptFor
  )
    kept.clear();
  keptFor = key.person ?? keptFor;
  const id = keyOf(key);
  const found = kept.get(id);
  if (
    found &&
    !fresh &&
    found.core === core &&
    found.agentId === agentId &&
    core.agents[agentId] === found.agent
  )
    return found.agent;
  if (found) kept.delete(id);
  // The registry holds one agent per local id: any other kept under this one is let go first.
  const sameId = [...kept.entries()].filter(
    ([, entry]) => entry.agentId === agentId,
  );
  for (const [other] of sameId) kept.delete(other);
  const { agent, unregister } = core.registerProxiedAgent({
    agentId,
    runtimeAgentId: key.runtimeAgentId,
  });
  agent.threadId = key.threadId;
  // Before its first join builds the delegate that joins.
  hearsCursorLost(agent);
  // Heard from before its first run or join, so it knows every run the agent ever heard.
  const story = followLastRun(agent);
  stories.set(agent, story);
  const stopFullReplay = resumesFromWhatItHas(agent);
  // And a snapshot older than the screen never takes away what came after it (`snapshotOver`).
  const stopOlderSnapshots = snapshotsKeepNewer(agent);
  const stopRebuilds = rebuildsReplayedMessages(agent);
  // A thread drawn again from its replay is drawn off screen (`redrawn-thread.ts`).
  const stopRedraws = watchRedraws(agent);
  const stopGuard = () => {
    stopFullReplay();
    stopOlderSnapshots();
    stopRebuilds();
    stopRedraws();
  };
  kept.set(id, { core, agentId, agent, story, stopGuard, unregister });
  return agent;
}

/**
 * Whether `agent` is still the one kept for its conversation, and so still registered. Not once it
 * has been let go (signed out, another organization, too many conversations since).
 */
export function isKeptAgent(agent: AbstractAgent): boolean {
  for (const entry of kept.values()) if (entry.agent === agent) return true;
  return false;
}

/**
 * The last run a kept agent has heard, however long ago: how it ended, and its id. A join that
 * resumes the thread is sent nothing it already had, so it hears no run of its own to say how the
 * last one ended. Undefined for an agent that is not kept.
 */
export function heardRuns(agent: AbstractAgent): RunStory | undefined {
  return stories.get(agent);
}

/**
 * `useAgent` for a conversation, with the agent kept from the last time it was open.
 *
 * Asked for once when the conversation opens, and again only when what it is kept by changes or it
 * has been let go.
 *
 * A kept agent still JOINED when the conversation opens again (its Bot was answering when the person
 * went elsewhere, and the join is streaming that run in) is taken back as it is: live, so the screen
 * shows the run going on, never a stored copy that has the command but not yet its end, which read
 * "interrupted" until a new join caught up. The SDK passes a join's events on as the messages
 * change, which every subscriber hears, the screen's included (see `liveJoin`).
 *
 * A kept agent running a TURN (one a screen that has closed started, `busyElsewhere`, or any other
 * run) is not taken back: it goes on, unregistered, as a closed conversation's agent always did, and
 * this screen starts afresh and joins the thread as before. Taken back, the screen would not hear
 * that run: the SDK hands a run's events to the subscribers the agent had when the run began, and
 * the screen's subscription is newer.
 */
export function useKeptAgent({
  agentId,
  runtimeAgentId,
  threadId,
  person,
  busyElsewhere,
  updates,
}: {
  agentId: string;
  runtimeAgentId: string;
  threadId: string;
  person: string | undefined;
  busyElsewhere: () => boolean;
  updates: UseAgentUpdate[];
}): { agent: AbstractAgent; isReady: boolean } {
  const { copilotkit } = useCopilotKit();
  const organization = useCurrentOrganizationId();
  const key: KeptAgentKey = { person, organization, runtimeAgentId, threadId };
  const id = keyOf(key);
  const [openedIn] = useState(agentEra);
  /*
   * What this screen's agent is held by, but the person: one only now known keeps the agent it has.
   * `release` is set for an agent that is not kept (see `era`), which this screen lets go itself.
   */
  const held = useRef<{
    without: string;
    core: Core;
    agent: AbstractAgent;
    release: (() => void) | null;
  } | null>(null);
  const without = keyOf({ ...key, person: undefined });
  const now = held.current;
  if (
    now === null ||
    now.without !== without ||
    now.core !== copilotkit ||
    (now.release === null && !isKeptAgent(now.agent)) ||
    copilotkit.agents[agentId] !== now.agent
  ) {
    now?.release?.();
    if (openedIn !== era) {
      // Everything kept was let go while this was open: an agent of its own, kept by nobody.
      const { agent, unregister } = copilotkit.registerProxiedAgent({
        agentId,
        runtimeAgentId,
      });
      agent.threadId = threadId;
      const stopRebuilds = rebuildsReplayedMessages(agent);
      const stopOlderSnapshots = snapshotsKeepNewer(agent);
      held.current = {
        without,
        core: copilotkit,
        agent,
        release: () => {
          stopRebuilds();
          stopOlderSnapshots();
          unregister();
        },
      };
    } else {
      // Only as the conversation opens: an agent this screen is running is never swapped for another.
      const waiting = now === null ? kept.peek(id)?.agent : undefined;
      const fresh =
        waiting !== undefined &&
        (busyElsewhere() || (waiting.isRunning && !liveJoin(waiting)));
      held.current = {
        without,
        core: copilotkit,
        agent: keptAgent(copilotkit, key, agentId, { fresh }),
        release: null,
      };
    }
  }
  // An agent not kept goes when the screen does, as every conversation's agent once did.
  useEffect(() => () => held.current?.release?.(), []);
  // Registered above, so this binds to it as it would to any registered agent, and is ready at once.
  return useAgent({ agentId, updates });
}

/** Let every kept agent go, and any conversation still open with them: on signing out. */
export function forgetAgents(): void {
  kept.clear();
  keptFor = undefined;
  era += 1;
}
keptByThePage(forgetAgents);

// Conversations belong to an organization; no agent is kept across a change of the one worked in.
onOrganizationChange(() => forgetAgents());
