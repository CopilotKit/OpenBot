import { motion, useReducedMotionConfig } from "motion/react";
import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { SETTLE_EASE, usePlaying } from "./stage";

/**
 * Onboarding's words, coming in one by one at the prototype's pace (TextEffect's "fade-in-blur"
 * at half speed): each rises 20px out of a 12px blur, 0.1s after the one before, fading in over
 * 0.9s and settling in 1.2s. A screen reader reads the sentence whole (a heading's `aria-label`, a
 * paragraph's screen-reader text); the words themselves are hidden from it.
 *
 * Two cues for what comes next. `onStarted` comes half a second after the last word starts, while
 * it still rises, so the next part overlaps it, as the prototype's parts do. `onDone` comes once
 * the last word has settled.
 *
 * `text` may hold icon tokens, `[name]`, drawn from `icons` like a word and left out of the label.
 * With "reduce motion" every word is there at once and both cues come on the first frame.
 */

const STAGGER = 0.1;
/** How long a word takes to settle: its rise, the longest of its three changes. */
const DURATION = 1.2;
const FADE = 0.9;
const UNBLUR = 1;
/** From the last word's start to `onStarted`. */
const OVERLAP = 0.5;

/** An icon token, `[name]`, with the stop that may follow it. */
const TOKEN = /^\[([a-z0-9-]+)\]([.,!?;:]?)$/i;

/** The sentence as a screen reader reads it: the words, and a token's stop on the word before. */
function labelOf(parts: string[]): string {
  const words: string[] = [];
  for (const part of parts) {
    const token = TOKEN.exec(part);
    if (!token) words.push(part);
    else if (token[2] && words.length) words[words.length - 1] += token[2];
  }
  return words.join(" ");
}

export function TextEffect({
  text,
  icons,
  delay = 0,
  className,
  onStarted,
  onDone,
  as = "p",
}: {
  text: string;
  icons?: Record<string, ReactNode>;
  delay?: number;
  className?: string;
  onStarted?: () => void;
  onDone?: () => void;
  as?: "p" | "h1" | "h2";
}) {
  const reduce = useReducedMotionConfig() ?? false;
  // In a `Part` still to come, the words wait, hidden, and `onDone` waits with them.
  const playing = usePlaying();
  const parts = text.split(/\s+/).filter(Boolean);
  const label = labelOf(parts);
  const started = useRef(onStarted);
  started.current = onStarted;
  const done = useRef(onDone);
  done.current = onDone;
  const last = delay + Math.max(parts.length - 1, 0) * STAGGER;

  useEffect(() => {
    if (!playing) return;
    if (reduce) {
      started.current?.();
      done.current?.();
      return;
    }
    const timers = [
      setTimeout(
        () => started.current?.(),
        Math.round((last + OVERLAP) * 1000),
      ),
      setTimeout(() => done.current?.(), Math.round((last + DURATION) * 1000)),
    ];
    return () => timers.forEach(clearTimeout);
  }, [reduce, last, playing]);

  const Tag = as;
  /*
   * READ WHOLE, WHATEVER THE ELEMENT. A heading is named by its label. A paragraph can't carry one
   * (screen readers skip it there), so it holds the sentence as text only they read, inside it:
   * inside a `<del>`, that text is read as deleted too.
   */
  const heading = as !== "p";
  return (
    <Tag
      aria-label={heading ? label : undefined}
      className={cn("text-pretty", className)}
    >
      {heading ? null : <span className="sr-only">{label}</span>}
      {parts.map((part, index) => {
        const token = TOKEN.exec(part);
        const content = token ? (
          <>
            {icons?.[token[1]]}
            {token[2]}
          </>
        ) : (
          part
        );
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the words of a fixed sentence keep their places.
          <span key={index}>
            <motion.span
              data-word
              aria-hidden="true"
              className="inline-block align-baseline"
              initial={
                reduce ? false : { opacity: 0, y: 20, filter: "blur(12px)" }
              }
              animate={
                playing
                  ? { opacity: 1, y: 0, filter: "blur(0px)" }
                  : { opacity: 0, y: 20, filter: "blur(12px)" }
              }
              transition={
                reduce
                  ? { duration: 0 }
                  : {
                      opacity: {
                        delay: delay + index * STAGGER,
                        duration: FADE,
                        ease: "easeOut",
                      },
                      y: {
                        delay: delay + index * STAGGER,
                        duration: DURATION,
                        ease: SETTLE_EASE,
                      },
                      filter: {
                        delay: delay + index * STAGGER,
                        duration: UNBLUR,
                        ease: "easeOut",
                      },
                    }
              }
            >
              {content}
            </motion.span>
            {index < parts.length - 1 ? " " : null}
          </span>
        );
      })}
    </Tag>
  );
}
