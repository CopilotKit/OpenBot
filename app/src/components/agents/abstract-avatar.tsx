import Avatar from "boring-avatars";
import { useBotLook } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";

/**
 * A Bot's avatar: its orb, or its face in a skin that has not opted in to orbs. The orb is drawn in
 * the finish the Bot saved (`finish`), else its seed's (`botFinish`).
 */
export function AbstractAvatar({
  name,
  seed,
  finish,
  size = 40,
}: {
  name: string;
  /** The Bot's own seed; null where the app holds no record of it: the neutral orb, never its id's. */
  seed: string | null;
  /** The finish somebody chose for the Bot; null where there is no Bot record. Always passed. */
  finish: string | null | undefined;
  size?: number;
}) {
  if (useBotLook() === "orb" || seed === null) {
    return <BotOrb finish={finish} name={name} seed={seed} size={size} />;
  }

  return (
    <span
      role="img"
      aria-label={name}
      className="inline-flex shrink-0 overflow-hidden rounded-full"
      style={{ height: size, width: size }}
    >
      {/* The drawing carries its own role; hidden so the coworker is announced once, by name. */}
      <span aria-hidden="true" className="contents">
        <Avatar name={seed} size={size} />
      </span>
    </span>
  );
}
