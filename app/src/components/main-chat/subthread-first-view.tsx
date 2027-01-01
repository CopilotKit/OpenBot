import { BotOrb } from "@/components/agents/bot-orb";
import type { GreetedBot } from "@/components/bots/first-greeting";
import { IconLayoutGrid, IconMagic, IconMessage } from "@/components/icons";
import { firstWordsFor } from "@/lib/bot-maker";
import { finishAttributes } from "@/lib/finish";

/**
 * A NEW SUBTHREAD'S FIRST VIEW, as the design draws its empty draft (`welcome`): the Bot's orb and
 * name, then three rows. The Bot's starter, which sends it as the first message; Use a skill, which
 * opens the Bot's skills; and Explore Bots. The same for every Bot, made here or connected over
 * AG-UI: it reads only the Bot itself (`firstWordsFor`, the starter a main chat's first view offers).
 */
export function SubthreadFirstView({
  bot,
  onStart,
  onSkills,
  onExplore,
  disabled = false,
}: {
  bot: GreetedBot;
  /** Send this as the first message, which makes the subthread. */
  onStart: (text: string) => void;
  /** Open the Bot's skills. */
  onSkills: () => void;
  /** Open Explore Bots. */
  onExplore: () => void;
  /** While the first message is being sent: the rows wait. */
  disabled?: boolean;
}) {
  const { starter } = firstWordsFor(bot);
  return (
    <div
      className="subthread-first-view"
      data-slot="subthread-first-view"
      {...finishAttributes(bot.avatarSeed, bot.finish)}
    >
      <span aria-hidden className="subthread-first-view-orb">
        <BotOrb
          finish={bot.finish}
          name={bot.name}
          seed={bot.avatarSeed}
          size={38}
        />
      </span>
      <h2>{bot.name}</h2>
      <div className="subthread-first-view-rows">
        <button
          disabled={disabled}
          onClick={() => onStart(starter)}
          type="button"
        >
          <IconMessage aria-hidden />
          <span>{starter}</span>
        </button>
        <button disabled={disabled} onClick={onSkills} type="button">
          <IconMagic aria-hidden />
          <span>Use a skill</span>
        </button>
        <button disabled={disabled} onClick={onExplore} type="button">
          <IconLayoutGrid aria-hidden />
          <span>Explore Bots</span>
        </button>
      </div>
    </div>
  );
}
