import { type RegisterableHotkey, useHotkeys } from "@tanstack/react-hotkeys";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { CHAT_CARD, ChatFold } from "@/components/gallery/fold";
import { Badge, type Tone } from "@/components/gallery/frame";
import { IconCheck } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { isComposing } from "@/lib/composing";
import { useToolPlace } from "@/lib/copilot/tool-place";
import { useListWords } from "@/lib/inbox/design-words";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { EASE_OUT } from "@/lib/motion";
import { useAnswerSurface, useWorkDock } from "@/lib/requests/drawn-once";
import { offerCard } from "@/lib/requests/live-cards";
import { cn } from "@/lib/utils";
import { useNewestDecision } from "./newest-decision";

/** One answer a person can give. */
export type DecisionOption = {
  value: string;
  label: string;
  /** What picking it does, in a line. */
  description?: string;
};

/** The answer, once given: drawn as one line where the choices were. */
export type DecisionAnswer = {
  /** The badge: "Approved", "Declined", "Answered". */
  label: string;
  /** The line under it, when it says more than the badge: the option picked, in its own words. */
  choice?: string;
  /** Words the person typed with it, if any. */
  note?: string;
  tone: Tone;
  /** The wait closed with nothing chosen: its line carries no tick. */
  unchosen?: boolean;
  /**
   * How a wait closed without the person's answer: left unanswered, or turned away before it ran
   * (`lib/copilot/unanswered.ts`). Carried on the card as its state.
   */
  ended?: "not-answered" | "not-run";
};

/** The value the "something else" row submits. */
export const OTHER = "__other__";

const COLLAPSE_SECONDS = 0.22;
const CHOICE_ROW =
  "flex w-full items-center gap-2.5 rounded-md border border-transparent px-2.5 py-1.5 transition-colors duration-150 has-[:focus-visible]:border-ring has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50 data-picked:border-border data-picked:bg-accent";

/**
 * A card that waits on a person's answer: a Bot's question, a Bot asking for approval, or OpenBot
 * asking before a Bot uses an app.
 *
 * Laid out as T3 Code lays out its questions: the answers are rows, each with what it does under
 * it, the first picked to start with, and one button at the bottom right that sends the picked one
 * and is named for it, so it always says what pressing it will do. Where the Bot can take words
 * instead of a choice, the last row is a field for them.
 *
 * THE KEYBOARD. 1 to 9 pick a row and Enter sends it, as in T3 Code, but only on the newest card
 * that is waiting (`useNewestDecision`), so two cards never both take a key, and never while the
 * person is typing somewhere (TanStack's single-key hotkeys skip inputs and contenteditable, so
 * the message box keeps every digit). The rows are native radios, so Up and Down move between them.
 *
 * ANSWERING FOLDS THE CARD. The rows and the button close up and the answer takes their place as one
 * line, so a conversation that asked ten things does not stay ten cards tall. Shown already folded
 * when the card is drawn answered (`initial={false}`), and without movement for anybody who asked
 * for less of it.
 */
export function DecisionCard({
  title,
  caption,
  children,
  options,
  other,
  answer,
  onSubmit,
  submitting = false,
  disabled = false,
  error,
  submitLabel,
  className,
  secondary,
}: {
  title: string;
  /** One line under the title: why this is being asked. */
  caption?: ReactNode;
  /** What the person needs to decide, between the header and the answers. */
  children?: ReactNode;
  options: DecisionOption[];
  /** Offer a last row for words instead of a choice. */
  other?: { placeholder: string };
  /** Set once answered. */
  answer?: DecisionAnswer;
  onSubmit: (value: string, text: string) => void;
  /** An answer is on its way: everything holds still. */
  submitting?: boolean;
  /** Drawn, but not answerable yet: nothing is on its way, so nothing says it is. */
  disabled?: boolean;
  /** Why the last answer didn't go, kept whole so a hold is drawn calmly (lib/load-failure.tsx). */
  error?: Failure | null;
  /** The button's label when it shouldn't echo the picked answer. */
  submitLabel?: string;
  /** Laid over the card's own classes, for a place that sets its width (onboarding's first task). */
  className?: string;
  /** A second control beside the send button, before it: one that goes somewhere, never an answer. */
  secondary?: ReactNode;
}) {
  const id = useId();
  const reduceMotion = useReducedMotion();
  const [picked, setPicked] = useState(options[0]?.value ?? OTHER);
  const [text, setText] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLElement>(null);
  const waiting = !answer;
  const held = submitting || disabled;
  // Where its answers are offered: here, or in the dock alone (`answerSurface`).
  const toolCallId = useToolPlace()?.toolCallId;
  const dock = useWorkDock();
  const { surface, request: dockRequest } = useAnswerSurface(
    waiting ? toolCallId : null,
  );
  const inDock = surface === "dock";
  const keyed = useNewestDecision(id, waiting && !held && !inDock);
  // The chip's word: the new design's one signal for what waits on the person, or today's.
  const listWords = useListWords();

  /*
   * A card a Bot drew for a tool call, waiting and answerable: offered to the decision dock by its
   * call, so the dock shows its answers and sends the one pressed the card's own way
   * (`lib/requests/live-cards.ts`). Withdrawn the moment it is answered, held or gone.
   */
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  const offered = options.map(({ value, label }) => ({ value, label }));
  const offeredKey = JSON.stringify([offered, Boolean(other)]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: offered again only when what it offers changes (offeredKey).
  useEffect(() => {
    if (!toolCallId || !waiting || held) return;
    return offerCard(toolCallId, {
      options: offered,
      takesWords: Boolean(other),
      submit: (given) =>
        "words" in given
          ? submitRef.current(OTHER, given.words)
          : submitRef.current(given.value, ""),
    });
  }, [toolCallId, waiting, held, offeredKey]);

  const values = [...options.map((option) => option.value)];
  if (other) values.push(OTHER);
  const pickedOption = options.find((option) => option.value === picked);
  const canSend = !held && (picked !== OTHER || text.trim().length > 0);
  const send = () => {
    if (canSend) onSubmit(picked, picked === OTHER ? text.trim() : "");
  };
  const pick = (value: string) => {
    setPicked(value);
    if (value === OTHER) field.current?.focus();
  };

  useHotkeys(
    [
      ...values.slice(0, 9).map((value, index) => ({
        hotkey: String(index + 1) as RegisterableHotkey,
        callback: () => pick(value),
      })),
      {
        hotkey: "Enter" as RegisterableHotkey,
        /*
         * Only when nothing else has focus, or this card does. Enter on a focused link or button
         * elsewhere is that control's, and must not answer a card the person is not looking at.
         */
        callback: (event) => {
          const focused = document.activeElement;
          if (
            focused &&
            focused !== document.body &&
            !card.current?.contains(focused)
          )
            return;
          event.preventDefault();
          send();
        },
        options: { preventDefault: false },
      },
    ],
    { enabled: keyed, conflictBehavior: "allow" },
  );

  const fold = {
    duration: reduceMotion ? 0 : COLLAPSE_SECONDS,
    ease: EASE_OUT,
  };

  return (
    <figure
      ref={card}
      {...CHAT_CARD}
      className={cn(
        "my-2 w-full max-w-2xl overflow-hidden rounded-xl border border-border border-t-border-lit bg-card",
        className,
      )}
      data-slot="decision-card"
      // Where the question stands: waiting, answered, or closed without an answer (and how).
      data-state={answer ? (answer.ended ?? "answered") : "waiting"}
      data-tool-call-id={toolCallId}
    >
      <figcaption className="flex items-start gap-2 px-3 pt-3 pb-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-sm">{title}</p>
          {caption ? (
            <p className="mt-0.5 text-muted-foreground text-xs">{caption}</p>
          ) : null}
        </div>
        {/* Swapped in place, so the badge's change of word is the only thing that moves. */}
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            // A 2px blur while the two words cross, so they read as one badge changing, not two overlapping.
            animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
            // The title's line height, centred, so the badge sits level with the title.
            className="flex h-5 shrink-0 items-center"
            exit={{ opacity: 0, scale: 0.9, filter: "blur(2px)" }}
            initial={{ opacity: 0, scale: 0.9, filter: "blur(2px)" }}
            // A Bot can refuse the answer while the waiting badge is still leaving.
            key={answer?.label ?? "waiting"}
            transition={fold}
          >
            {answer ? (
              <Badge tone={answer.tone}>{answer.label}</Badge>
            ) : (
              <Badge tone="caution">{listWords.waiting}</Badge>
            )}
          </motion.span>
        </AnimatePresence>
      </figcaption>

      {/*
       * ANSWERED IN THE DOCK, NOT HERE (`answerSurface`, drawn-once.ts): where the dock is in charge
       * and lists this card's request, the dock alone offers its answers. The card keeps what it asks
       * and leads there, as a file request's card does. Drawn with both, one question had two live sets
       * of answers.
       */}
      {inDock && dockRequest ? (
        <>
          {children ? <div className="px-3 pb-2.5">{children}</div> : null}
          <div className="flex flex-wrap justify-end gap-2 border-border border-t px-3 py-2">
            {secondary}
            <Button
              onClick={() => dock?.review(dockRequest.id)}
              size="sm"
              variant="outline"
            >
              Review request
            </Button>
          </div>
        </>
      ) : null}
      <AnimatePresence initial={false}>
        {waiting && !inDock ? (
          <motion.div
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            initial={{ height: 0, opacity: 0 }}
            key="choices"
            style={{ overflow: "hidden" }}
            transition={fold}
          >
            {/*
             * What to decide and the answers are folded to fit the chat it is drawn in (`ChatFold`):
             * a dozen long answers stood taller than the window. The button that sends stays under
             * the fold, always in view, and names the answer picked.
             */}
            <ChatFold controlsClassName="px-3 pt-1.5">
              {children ? <div className="px-3 pb-2.5">{children}</div> : null}
              {/*
               * Native radios, one group per card, styled as rows: the browser gives them the radio
               * group's keys (Tab to the picked row, Up and Down to move) and screen readers name
               * them as choices.
               */}
              {/* A fieldset is as wide as its longest word unless told otherwise, which clipped a long link. */}
              <fieldset
                aria-label={title}
                className="grid min-w-0 gap-1 border-border border-t px-3 py-2"
              >
                {/*
                 * ONLY A CLICK OR A KEY PICKS, AND ONLY THE PICKED ROW LOOKS PICKED. A row under the
                 * pointer used to take a tint all but the picked row's, so moving the pointer across
                 * the card made "Allow for this conversation" look chosen (PX-40, PX-45 in the parity
                 * runs). The pointer now only darkens the row's own ring, as a radio's hover does.
                 */}
                {options.map((option, index) => (
                  <label
                    className={cn(CHOICE_ROW, "group cursor-pointer")}
                    data-picked={picked === option.value ? "" : undefined}
                    key={option.value}
                  >
                    <input
                      // Named for the answer, with what it does read after it.
                      aria-describedby={
                        option.description ? `${id}-${index}` : undefined
                      }
                      aria-label={option.label}
                      checked={picked === option.value}
                      className="peer sr-only"
                      disabled={held}
                      name={id}
                      onChange={() => pick(option.value)}
                      type="radio"
                      value={option.value}
                    />
                    <Dot on={picked === option.value} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-sm leading-snug">
                        {option.label}
                      </span>
                      {option.description ? (
                        <span
                          className="block break-words text-muted-foreground text-xs"
                          id={`${id}-${index}`}
                        >
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                    <Key index={index} />
                  </label>
                ))}
                {other ? (
                  <div
                    className={CHOICE_ROW}
                    data-picked={picked === OTHER ? "" : undefined}
                  >
                    <input
                      aria-label={other.placeholder}
                      checked={picked === OTHER}
                      className="peer sr-only"
                      disabled={held}
                      name={id}
                      onChange={() => pick(OTHER)}
                      type="radio"
                      value={OTHER}
                    />
                    <Dot on={picked === OTHER} />
                    <input
                      aria-label="Your answer"
                      className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                      disabled={held}
                      onChange={(event) => setText(event.target.value)}
                      onFocus={() => setPicked(OTHER)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !isComposing(event)) {
                          event.preventDefault();
                          send();
                        }
                      }}
                      placeholder={other.placeholder}
                      ref={field}
                      value={text}
                    />
                    <Key index={values.length - 1} />
                  </div>
                ) : null}
              </fieldset>
            </ChatFold>
            {error ? (
              <p className="px-3 pb-2 text-destructive text-sm" role="alert">
                {failureSaid(error)}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2 border-border border-t px-3 py-2">
              {secondary}
              <Button
                aria-busy={submitting || undefined}
                disabled={!canSend}
                onClick={send}
                size="sm"
              >
                {submitting
                  ? "Sending…"
                  : picked === OTHER
                    ? "Send"
                    : (submitLabel ?? pickedOption?.label ?? "Send")}
              </Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {answer ? (
          <motion.div
            animate={{ height: "auto", opacity: 1 }}
            initial={{ height: 0, opacity: 0 }}
            key="answer"
            style={{ overflow: "hidden" }}
            transition={{ ...fold, delay: reduceMotion ? 0 : 0.06 }}
          >
            <p className="flex min-w-0 items-center gap-2 border-border border-t px-3 py-2 text-sm">
              {answer.unchosen ? null : (
                <IconCheck
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
              )}
              <span
                className={cn(
                  "font-medium",
                  answer.unchosen && "font-normal text-muted-foreground",
                )}
              >
                {answer.choice ?? answer.label}
              </span>
              {answer.note ? (
                <span className="min-w-0 truncate text-muted-foreground">
                  “{answer.note}”
                </span>
              ) : null}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </figure>
  );
}

/** The radio's dot: a ring, filled in on the picked row. */
function Dot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-3.5 shrink-0 rounded-full border transition-[border-width,border-color] duration-150",
        on
          ? "border-4 border-primary"
          : "border-muted-foreground group-hover:border-foreground",
      )}
    />
  );
}

/** The digit that picks a row. Hidden from screen readers: the row is already a radio. */
function Key({ index }: { index: number }) {
  if (index > 8) return null;
  return (
    <kbd
      aria-hidden
      className="ml-auto shrink-0 px-1 font-mono text-muted-foreground text-xs leading-5"
    >
      {index + 1}
    </kbd>
  );
}
