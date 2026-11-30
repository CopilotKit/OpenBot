import {
  type AbstractAgent,
  type CopilotKitCore,
  type UseAgentUpdate,
  useAgent,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { LRUCache } from "lru-cache";
import { useRef } from "react";
import { followLastRun } from "@/lib/copilot/stopped-turn";
import {
  onOrganizationChange,
  useCurrentOrganizationId,
} from "@/lib/organizations/current";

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
  unregister: () => void;
};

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
    entry.unregister();
  },
});
const stories = new WeakMap<AbstractAgent, RunStory>();
/** The person the kept agents are for: another person's are never handed out. */
let keptFor: string | undefined;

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
  // Heard from before its first run or join, so it knows every run the agent ever heard.
  const story = followLastRun(agent);
  stories.set(agent, story);
  kept.set(id, { core, agentId, agent, story, unregister });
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
 * has been let go. A kept agent still busy when the conversation opens again (a join or a turn left
 * running when the person went elsewhere) is not taken back: it goes on, unregistered, as a closed
 * conversation's agent always did, and this one starts afresh and joins the thread as before.
 * Taken back, the screen would not hear that run: the SDK hands a run's events to the subscribers
 * the agent had when the run began, and the screen's subscription is newer. `busyElsewhere` says
 * whether a turn of this conversation is still going in a screen that closed.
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
  // What this screen's agent is held by, but the person: one only now known keeps the agent it has.
  const held = useRef<{
    without: string;
    core: Core;
    agent: AbstractAgent;
  } | null>(null);
  const without = keyOf({ ...key, person: undefined });
  const now = held.current;
  if (
    now === null ||
    now.without !== without ||
    now.core !== copilotkit ||
    !isKeptAgent(now.agent) ||
    copilotkit.agents[agentId] !== now.agent
  ) {
    // Only as the conversation opens: an agent this screen is running is never swapped for another.
    const waiting = now === null ? kept.peek(id)?.agent : undefined;
    const fresh =
      waiting !== undefined && (waiting.isRunning || busyElsewhere());
    held.current = {
      without,
      core: copilotkit,
      agent: keptAgent(copilotkit, key, agentId, { fresh }),
    };
  }
  // Registered above, so this binds to it as it would to any registered agent, and is ready at once.
  return useAgent({ agentId, updates });
}

/** Let every kept agent go: on signing out. */
export function forgetAgents(): void {
  kept.clear();
  keptFor = undefined;
}

// Conversations belong to an organization; no agent is kept across a change of the one worked in.
onOrganizationChange(() => forgetAgents());
