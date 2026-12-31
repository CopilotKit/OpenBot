import {
  type ComponentProps,
  type ComponentType,
  useLayoutEffect,
  useRef,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconArrowUpRight,
  IconAt,
  IconChevronRight,
  IconDeviceDesktop,
  IconMessage,
} from "@/components/icons";
import { firstWordsFor } from "@/lib/bot-maker";
import { finishAttributes } from "@/lib/finish";

/*
 * BotOrb takes the finish to draw from the new design's orbs (A1); this reads the prop until that
 * lands everywhere, as the finish picker does.
 */
const Orb = BotOrb as ComponentType<
  ComponentProps<typeof BotOrb> & { finish?: string | null }
>;

/** What a Bot's first view needs to know of it. A connected agent has all of it too. */
export type GreetedBot = {
  id: string;
  name: string;
  avatarSeed: string;
  finish?: string | null;
  roleDescription: string;
};

/**
 * A new Bot's first view, in the empty main chat: its orb, its name, a line on what it does (its
 * template's summary for a Bot just made from one, else its instructions, at most 150 characters),
 * and what to do first: send its starter, work with another Bot, and open its computer where it has
 * one. The same for every Bot, made here or connected over AG-UI: it reads only the Bot itself.
 *
 * The orb is where New Bot's orb lands when the Bot is made (bot-maker.css, `data-birth`): it is
 * named for the view transition, and without one it arrives from 8px below over 220ms. Nothing moves
 * under reduced motion, in a hidden tab, or while the keyboard is in use.
 */
export function FirstGreeting({
  bot,
  onStart,
  onWorkWithAnother,
  onOpenComputer,
}: {
  bot: GreetedBot;
  /** Send this as the first message. */
  onStart: (text: string) => void;
  /** Bring another Bot into this conversation. */
  onWorkWithAnother: () => void;
  /** Open the Bot's computer. Left out for a Bot with none, and the row isn't drawn. */
  onOpenComputer?: () => void;
}) {
  const words = firstWordsFor(bot);
  const orb = useRef<HTMLSpanElement>(null);

  // Arriving from New Bot where no view transition carried the orb: it rises the last 8px.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.dataset.birth !== "arrive") return;
    delete root.dataset.birth;
    const quiet =
      document.hidden ||
      root.hasAttribute("data-keys") ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (quiet) return;
    orb.current?.animate?.(
      [
        { transform: "translateY(8px)", opacity: 0.6 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 220, easing: "cubic-bezier(.23,1,.32,1)", fill: "backwards" },
    );
  }, []);

  return (
    <div
      className="first-greeting"
      {...finishAttributes(bot.avatarSeed, bot.finish)}
    >
      <span className="first-greeting-orb" ref={orb}>
        <Orb
          finish={bot.finish}
          name={bot.name}
          seed={bot.avatarSeed}
          size={48}
        />
      </span>
      <h2>{bot.name}</h2>
      <p>{words.about}</p>
      <div className="first-greeting-rows">
        <button onClick={() => onStart(words.starter)} type="button">
          <IconMessage aria-hidden />
          <span>{words.starter}</span>
          <IconArrowUpRight aria-hidden />
        </button>
        <button onClick={onWorkWithAnother} type="button">
          <IconAt aria-hidden />
          <span>Work with another Bot</span>
          <IconArrowUpRight aria-hidden />
        </button>
        {onOpenComputer ? (
          <button onClick={onOpenComputer} type="button">
            <IconDeviceDesktop aria-hidden />
            <span>Open computer</span>
            <IconChevronRight aria-hidden />
          </button>
        ) : null}
      </div>
    </div>
  );
}
