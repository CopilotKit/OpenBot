import {
  FINISHES,
  type Finish,
  type FinishName,
  finishNamed,
} from "@openbot/tokens/finishes";
import { animate } from "motion";
import { useReducedMotion } from "motion/react";
import {
  type ComponentProps,
  type ComponentType,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChevronDown } from "@/components/icons";
import { botFinish } from "@/lib/finish";
import { EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";

/*
 * THE FINISH PICKER: the new design's one compact palette, in New Bot and in Bot settings.
 *
 * Every finish is named: each swatch is labelled by its finish ("Ruby", "Coral", …) and the name of
 * the one pointed at, focused or chosen is written under the swatches. The swatches are toggle
 * buttons in a group, one tab stop (the chosen one), arrows moving between them: choosing is a press,
 * never an arrow, because in Bot settings a choice is saved at once. Escape closes the palette and
 * gives focus back to the orb that opened it.
 *
 * Choosing changes nothing by itself: the host saves it (updateBot's `finish`) or keeps it for the
 * new Bot (createBot's `finish`). A saved name this app doesn't know draws as the Bot's seed and is
 * never offered back (`botFinish`).
 */

/** What the orb button says: "Choose orb color, Ruby". */
export function finishPickerLabel(finish: Finish): string {
  return `Choose orb color, ${finish.label}`;
}

/*
 * The orb in a finish. BotOrb takes the finish to draw from the new design's orbs (A1); this reads
 * the prop until that lands everywhere.
 */
const Orb = BotOrb as ComponentType<
  ComponentProps<typeof BotOrb> & { finish?: string | null }
>;

/** The swatch's own seed: a chosen finish is drawn the same whatever the seed. */
const swatchSeed = (name: FinishName) => `finish:${name}`;

/**
 * The orb that opens the palette: the Bot's orb in the finish it has (or will have), with a small
 * chevron disc, 56px in New Bot and 36px in Bot settings.
 */
export function FinishPickerTrigger({
  seed,
  finish,
  name,
  size,
  expanded,
  controls,
  onToggle,
  ref,
  className,
  id,
}: {
  /** The Bot's avatarSeed (a new Bot: any stable seed). */
  seed: string;
  /** The finish chosen or saved, if any. */
  finish: string | null | undefined;
  /** The Bot's name, for the orb. */
  name: string;
  size: 56 | 36;
  expanded: boolean;
  /** The palette's id. */
  controls: string;
  onToggle: () => void;
  ref?: Ref<HTMLButtonElement>;
  className?: string;
  id?: string;
}) {
  const drawn = botFinish(seed, finish).finish;
  return (
    <button
      aria-controls={controls}
      aria-expanded={expanded}
      aria-label={finishPickerLabel(drawn)}
      className={cn("finish-trigger", className)}
      data-finish={drawn.name}
      data-size={size}
      id={id}
      onClick={onToggle}
      ref={ref}
      title="Choose orb color"
      type="button"
    >
      <Orb finish={finish} name={name} seed={seed} size={size} />
      <span aria-hidden="true" className="finish-drop">
        <IconChevronDown />
      </span>
    </button>
  );
}

/** The 16 finishes in the design's order: the colours round the wheel, Marble, then the metals. */
export const PICKER_FINISHES: readonly Finish[] = FINISHES;

/**
 * The palette itself. Shown only while open (the host renders it under its trigger and removes it to
 * close). On opening, the chosen swatch takes focus and the palette arrives from 4px above.
 */
export function FinishPicker({
  id,
  value,
  onChoose,
  onClose,
  className,
}: {
  id: string;
  /** The finish chosen now (drawn from the seed when none was saved). */
  value: FinishName;
  /** A swatch was pressed. Pressing the chosen one is passed too; the host decides. */
  onChoose: (name: FinishName) => void;
  /** Escape: the host closes the palette and puts focus back on its trigger. */
  onClose: () => void;
  className?: string;
}) {
  const area = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  // The finish named under the swatches: pointed at, else focused, else chosen.
  const [shown, setShown] = useState<FinishName | null>(null);
  const [focused, setFocused] = useState<FinishName | null>(null);
  const label = finishNamed(shown ?? focused ?? value)?.label ?? "";

  // Opening: the chosen swatch takes focus, the palette comes into view and arrives.
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element
      .querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      ?.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: "nearest" });
    const keyboard = document.documentElement.hasAttribute("data-keys");
    if (reduce || keyboard || document.hidden) return;
    const motion = animate(
      element,
      { opacity: [0, 1], transform: ["translateY(-4px)", "none"] },
      { duration: 0.165, ease: EASE_OUT },
    );
    return () => motion.stop();
    // Once per opening: the palette is mounted to open it.
    // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  }, []);

  // A new choice keeps the tab stop on it.
  useEffect(() => {
    if (!area.current?.contains(document.activeElement)) setFocused(null);
  }, [value]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
      return;
    const buttons = [
      ...(area.current?.querySelectorAll<HTMLButtonElement>("[data-finish]") ??
        []),
    ];
    const here = event.target as HTMLButtonElement;
    const i = buttons.indexOf(here);
    if (i < 0) return;
    let next: HTMLButtonElement | undefined;
    if (event.key === "Home") next = buttons[0];
    else if (event.key === "End") next = buttons.at(-1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const step = event.key === "ArrowLeft" ? -1 : 1;
      next = buttons[(i + step + buttons.length) % buttons.length];
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      // The same column in the row above or below, by where the swatches are drawn.
      const top = (el: Element) => el.getBoundingClientRect().top;
      const left = (el: Element) => el.getBoundingClientRect().left;
      const rows = [...new Set(buttons.map(top))].sort((a, b) => a - b);
      const row = rows.indexOf(top(here));
      const y =
        rows[
          (row + (event.key === "ArrowDown" ? 1 : -1) + rows.length) %
            rows.length
        ];
      next = buttons
        .filter((el) => top(el) === y)
        .sort(
          (a, b) =>
            Math.abs(left(a) - left(here)) - Math.abs(left(b) - left(here)),
        )[0];
    } else return;
    event.preventDefault();
    event.stopPropagation();
    next?.focus();
  };

  const tabStop = focused ?? value;
  return (
    <div
      aria-label="Orb color"
      className={cn("finish-palette", className)}
      id={id}
      onBlur={(event) => {
        if (!area.current?.contains(event.relatedTarget as Node | null))
          setFocused(null);
      }}
      onKeyDown={onKeyDown}
      onPointerLeave={() => setShown(null)}
      ref={area}
      role="group"
    >
      <div className="finish-hues">
        {PICKER_FINISHES.map((finish) => (
          <button
            aria-label={finish.label}
            aria-pressed={finish.name === value}
            className="finish-swatch"
            data-finish={finish.name}
            key={finish.name}
            onClick={() => onChoose(finish.name)}
            onFocus={() => setFocused(finish.name)}
            onPointerOver={(event) => {
              if (event.pointerType === "mouse") setShown(finish.name);
            }}
            tabIndex={finish.name === tabStop ? 0 : -1}
            type="button"
          >
            <Orb
              finish={finish.name}
              name={finish.label}
              seed={swatchSeed(finish.name)}
              size={28}
            />
          </button>
        ))}
      </div>
      <span aria-hidden="true" className="finish-label">
        {label}
      </span>
    </div>
  );
}

/**
 * The finish a new Bot starts in: the first colour (not Marble, not a metal) none of the person's
 * Bots is drawn in, else the colours in turn by how many Bots they have.
 */
export function firstFreeFinish(
  bots: readonly { avatarSeed: string; finish?: string | null }[],
): FinishName {
  const colours = FINISHES.filter((finish) => !finish.finish).map(
    (finish) => finish.name,
  );
  const used = new Set(
    bots.map((bot) => botFinish(bot.avatarSeed, bot.finish).finish.name),
  );
  return (
    colours.find((name) => !used.has(name)) ??
    (colours[bots.length % colours.length] as FinishName)
  );
}
