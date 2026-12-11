import { motion, useReducedMotionConfig } from "motion/react";
import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { usePlaying } from "./stage";

/**
 * Onboarding's words, coming in one by one: each rises 20px out of a 12px blur, 0.05s after the
 * one before, in 0.6s. `speed` 0.5 is half that pace (the AI sentence). A screen reader reads the
 * sentence whole (a heading's `aria-label`, a paragraph's screen-reader text); the words
 * themselves are hidden from it.
 *
 * `text` may hold icon tokens, `[name]`, drawn from `icons` like a word and left out of the label.
 * With "reduce motion" every word is there at once and `onDone` comes on the first frame.
 */

const STAGGER = 0.05;
const DURATION = 0.6;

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
  speed = 1,
  delay = 0,
  className,
  onDone,
  as = "p",
}: {
  text: string;
  icons?: Record<string, ReactNode>;
  speed?: 1 | 0.5;
  delay?: number;
  className?: string;
  onDone?: () => void;
  as?: "p" | "h1" | "h2";
}) {
  const reduce = useReducedMotionConfig() ?? false;
  // In a `Part` still to come, the words wait, hidden, and `onDone` waits with them.
  const playing = usePlaying();
  const parts = text.split(/\s+/).filter(Boolean);
  const label = labelOf(parts);
  const stagger = STAGGER / speed;
  const duration = DURATION / speed;

  const done = useRef(onDone);
  done.current = onDone;
  const total = delay + Math.max(parts.length - 1, 0) * stagger + duration;

  useEffect(() => {
    if (!playing) return;
    if (reduce) {
      done.current?.();
      return;
    }
    const timer = setTimeout(() => done.current?.(), Math.round(total * 1000));
    return () => clearTimeout(timer);
  }, [reduce, total, playing]);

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
                      delay: delay + index * stagger,
                      duration,
                      ease: "easeOut",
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
