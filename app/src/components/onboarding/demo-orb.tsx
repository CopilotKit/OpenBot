import { BotOrbArt } from "@/components/agents/bot-orb";
import AgentOrb from "@/components/agents/orb/agent-orb";
import type { AIState } from "@/components/agents/orb/ai-core";
import { orbLook } from "@/lib/orb-look";

/** The states in which a Bot in a picture is at work, so its orb is live as `BotOrb`'s is. */
const AT_WORK: readonly AIState[] = ["listening", "thinking", "streaming"];

/**
 * An orb in one of onboarding's pictures: a Bot's, drawn as `BotOrb` draws it from its seed, or
 * OpenBot's own mark with no seed.
 *
 * A Bot's is still at rest and live while it works, as `BotOrb`'s is; OpenBot's mark is the live
 * `AgentOrb`, which moves in every state a picture shows. Decorative: the picture around it is
 * labelled, so the orb has no name of its own. `still` holds it while its picture is off screen.
 */
export function DemoOrb({
  seed,
  size,
  state = "idle",
  still = false,
}: {
  seed?: string;
  size: number;
  state?: AIState;
  still?: boolean;
}) {
  if (seed) {
    return (
      <span
        aria-hidden="true"
        className="bot-orb inline-flex shrink-0 rounded-full"
        data-orb="bot"
        data-state={state}
        data-variant={!still && AT_WORK.includes(state) ? "live" : "static"}
        style={{ height: size, width: size }}
      >
        <BotOrbArt look={orbLook(seed)} size={size} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 rounded-full"
      data-orb="openbot"
      data-state={state}
      style={{ height: size, width: size }}
    >
      <AgentOrb size={`${size}px`} state={state} still={still} />
    </span>
  );
}
