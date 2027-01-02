/**
 * One request, as the dock shows it on the phone: where it comes from, what it asks, and the answers it takes. Every
 * answer goes by the request's id, at the version shown; nothing typed in the message box answers it. The phone's
 * copy of the web app's (app/src/components/channels/requests/request-card.tsx), drawn with the phone's own approval
 * lines and decision words, in the asking Bot's finish (docs/app-guidelines.md: a finish's colours come by style).
 *
 * Its answers wait while one is on its way; others' don't. A dropped connection never counts as an answer or a
 * refusal: the card says it couldn't tell, and Check again reads the request before another answer can go.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Popover, type PopoverTriggerRef } from "heroui-native/popover";
import { type ReactNode, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  TextInput,
  View,
} from "react-native";
import { useCSSVariable } from "uniwind";
import type { BotRequest } from "../api/generated/model";
import { ApprovalLines } from "../approval-lines";
import {
  type ApprovalActionWords,
  approvalCaption,
  approvalCard,
} from "../approval-words";
import { BotMarkdown } from "../components/bot-markdown";
import { cn } from "../components/cn";
import { Icon } from "../components/icon";
import { Text } from "../components/text";
import type { FinishPaint } from "../finishes";
import {
  IconCheck,
  IconDots,
  IconMessage,
  IconPencil,
  IconPlayerPause,
  IconShieldCheck,
  type TablerIcon,
} from "../icons";
import { leadOf, plainMarkdown } from "../plain-markdown";
import { useRedesignColors } from "../use-redesign-colors";
import { cardRoom } from "./dock-room";
import { askedUnder } from "./dock-subject";
import { approvalDecisions, partsAnswer, runChoices } from "./dock-words";
import {
  answer as answerRequest,
  checkAgain,
  type RequestAnswer,
  type WriteOutcome,
} from "./request-writes";
import {
  clearOf,
  FADE_BOTTOM,
  FADE_TOP,
  NO_EDGES,
  type ScrollEdges,
  scrollEdges,
} from "./scroll-edges";

/** The mark a request carries in the dock: what kind of thing waits. */
export function requestMark(request: Pick<BotRequest, "kind">): TablerIcon {
  if (request.kind === "approval") return IconShieldCheck;
  if (request.kind === "run_limit") return IconPlayerPause;
  return IconMessage;
}

/** A press target of the dock: never under 44 points. */
const HIT = "min-h-11 items-center justify-center";

/** A quick reply: the Bot's choice chip, in its finish's message-box colours (the design's `.choices button`). */
export function ChoiceButton({
  label,
  paint,
  disabled,
  onPress,
}: {
  label: string;
  paint: FinishPaint;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      className={cn(
        HIT,
        "rounded-[3px] border px-[9px] py-1.5 active:opacity-70",
        disabled && "opacity-50",
      )}
      style={{
        backgroundColor: paint.composer.choiceFill,
        borderColor: paint.composer.choiceEdge,
      }}
    >
      <Text
        className="font-semibold text-[13px] leading-4"
        style={{ color: paint.composer.choiceInk }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

type Parts = NonNullable<NonNullable<BotRequest["question"]>["parts"]>;

/**
 * A question asked in parts, as it is being answered: the part shown, and each part's picked option and own words.
 * One part at a time, as the web app's dock asks them (its questionnaire): Next once the part shown is answered,
 * Back to the one before, and the send on the last.
 */
function usePartsForm(parts: Parts) {
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<string[]>(() => parts.map(() => ""));
  const [own, setOwn] = useState<string[]>(() => parts.map(() => ""));
  const answered = (index: number) =>
    (picked[index] || own[index] || "").trim() !== "";
  const complete = parts.every((_, index) => answered(index));
  const answer = () =>
    partsAnswer(
      parts,
      parts.map((_, index) =>
        [picked[index] ?? "", own[index] ?? ""].filter(Boolean),
      ),
    );
  return {
    parts,
    step,
    setStep,
    picked,
    setPicked,
    own,
    setOwn,
    answered,
    complete,
    answer,
  };
}
type PartsForm = ReturnType<typeof usePartsForm>;

/**
 * The part of a question asked in parts shown now: its options to pick, and Other for its own words, as the web app's
 * questionnaire and Claude Code's questions offer free text (a choice that opens a field, never a field beside every
 * list). A part with no options is its field. It is drawn whole under what the card says, with Back, where it stands
 * ("Question 1 of 2"), Next and the send (`PartsNav`) below it: none of it scrolls or fades (dock-room.ts).
 */
function QuestionParts({
  form,
  paint,
  disabled,
  onTyping,
}: {
  form: PartsForm;
  paint: FinishPaint;
  disabled: boolean;
  onTyping?: (typing: boolean) => void;
}) {
  const { parts, step, picked, setPicked, own, setOwn } = form;
  const several = parts.length > 1;
  // The parts whose own-words field is open: Other was pressed.
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  return (
    <View className="mt-3 gap-3">
      {parts.map((part, index) =>
        index !== step ? null : (
          <View key={`${part.header}:${part.question}`} className="gap-1.5">
            <Text className="font-medium text-[13.5px] leading-[19px]">
              {several ? (
                // The line's own height, or the text's default (24) would set the question's line.
                <Text tone="muted" className="text-[13.5px] leading-[19px]">
                  {part.header}:{" "}
                </Text>
              ) : null}
              {part.question}
            </Text>
            {part.options?.length ? (
              <View className="flex-row flex-wrap gap-[5px]">
                {part.options.map((option) => {
                  const on = picked[index] === option;
                  return (
                    <Pressable
                      key={option}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: on, disabled }}
                      disabled={disabled}
                      onPress={() =>
                        setPicked((all) =>
                          all.map((one, at) =>
                            at === index ? (on ? "" : option) : one,
                          ),
                        )
                      }
                      className={cn(
                        HIT,
                        "flex-row gap-1.5 rounded-[3px] border px-[9px] py-1.5",
                      )}
                      style={{
                        backgroundColor: paint.composer.choiceFill,
                        borderColor: on
                          ? paint.composer.choiceInk
                          : paint.composer.choiceEdge,
                      }}
                    >
                      {on ? <Icon icon={IconCheck} size={14} /> : null}
                      <Text
                        className="font-semibold text-[13px] leading-4"
                        style={{ color: paint.composer.choiceInk }}
                      >
                        {option}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            {part.options?.length && !opened.has(index) && !own[index] ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Other"
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => setOpened((all) => new Set(all).add(index))}
                className={cn(
                  HIT,
                  "flex-row gap-1.5 self-start rounded-[3px] px-2.5 active:bg-fill",
                  disabled && "opacity-50",
                )}
              >
                <Icon icon={IconPencil} size={16} color="accent-muted" />
                <Text tone="muted" className="font-semibold text-[13px]">
                  Other
                </Text>
              </Pressable>
            ) : (
              <TextInput
                accessibilityLabel={`${part.header}, in your own words`}
                // Opened by Other: the field takes the typing at once.
                autoFocus={Boolean(part.options?.length)}
                editable={!disabled}
                onFocus={() => onTyping?.(true)}
                onBlur={() => onTyping?.(false)}
                value={own[index]}
                onChangeText={(text) =>
                  setOwn((all) =>
                    all.map((one, at) => (at === index ? text : one)),
                  )
                }
                placeholder={
                  part.options?.length
                    ? "Or answer in your own words"
                    : "Your answer"
                }
                className="min-h-11 rounded-[3px] border border-field-border bg-field px-2.5 font-normal text-[14px] text-field-foreground placeholder:text-field-placeholder"
              />
            )}
          </View>
        ),
      )}
    </View>
  );
}

/**
 * The pinned row of a question asked in parts, as the web app's questionnaire row: Back from the second part on,
 * where it stands, then Next (once the part shown is answered) or, on the last part, the send that answers them all.
 */
function PartsNav({
  form,
  paint,
  disabled,
  onAnswered,
}: {
  form: PartsForm;
  paint: FinishPaint;
  disabled: boolean;
  onAnswered: (text: string) => void;
}) {
  const { parts, step, setStep, answered, complete } = form;
  const several = parts.length > 1;
  const last = step >= parts.length - 1;
  const ready = last ? complete : answered(step);
  return (
    <View className="mt-2 flex-row items-center gap-2 border-border border-t pt-2">
      {step > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => setStep(step - 1)}
          className={cn(HIT, "rounded-[3px] px-2 active:bg-fill")}
        >
          <Text className="font-semibold text-[13.5px]">Back</Text>
        </Pressable>
      ) : null}
      {several ? (
        <Text
          tone="muted"
          accessibilityLiveRegion="polite"
          className="flex-1 font-medium text-[12px] leading-4"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          Question {step + 1} of {parts.length}
        </Text>
      ) : (
        <View className="flex-1" />
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: disabled || !ready }}
        disabled={disabled || !ready}
        onPress={() => (last ? onAnswered(form.answer()) : setStep(step + 1))}
        className={cn(
          HIT,
          "rounded-[3px] px-3 active:opacity-70",
          (disabled || !ready) && "opacity-50",
        )}
        style={{ backgroundColor: paint.textFill }}
      >
        <Text
          className="font-semibold text-[13.5px]"
          style={{ color: paint.arrow }}
        >
          {!last
            ? "Next"
            : disabled
              ? "Sending…"
              : several
                ? "Send answers"
                : "Send answer"}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * What a card says, scrolling in the room the dock gives it, with each edge that has more beyond it
 * faded into the dock's own fill (`scrollEdges`, the web app's rule and sizes), as iOS and the web app
 * fade a scroll edge: a list cut mid-row reads as one that goes on. A body that fits, or is scrolled
 * to its end, is drawn as before.
 */
function FadingBody({
  children,
  onSizes,
}: {
  children: ReactNode;
  /** The height it is shown in and the height of all it holds, as they change: the card's room reads them. */
  onSizes?: (sizes: { viewport: number; content: number }) => void;
}) {
  const colors = useRedesignColors();
  const surface = useCSSVariable("--color-surface") as string | undefined;
  const fill = colors?.["dock-fill"] ?? surface ?? "#ffffff";
  const [edges, setEdges] = useState<ScrollEdges>(NO_EDGES);
  const sizes = useRef({ offset: 0, viewport: 0, content: 0 });
  const scroll = useRef<ScrollViewInstance>(null);
  const flashed = useRef(false);
  const measure = (next: Partial<typeof sizes.current>) => {
    sizes.current = { ...sizes.current, ...next };
    if ("viewport" in next || "content" in next) onSizes?.(sizes.current);
    const now = scrollEdges(sizes.current);
    // The first time there is more below, the scroll bar shows for a moment, as iOS asks of a scroll view that
    // comes into view with more in it (UIScrollView flashScrollIndicators).
    if (now.below && !flashed.current) {
      flashed.current = true;
      scroll.current?.flashScrollIndicators();
    }
    setEdges((was) =>
      was.above === now.above && was.below === now.below ? was : now,
    );
  };
  const fade = (to: "top" | "bottom") =>
    `linear-gradient(to ${to}, ${clearOf(fill)}, ${fill})`;
  return (
    <View style={{ flexGrow: 0, flexShrink: 1, minHeight: 0 }}>
      <ScrollView
        ref={scroll}
        style={{ flexGrow: 0, flexShrink: 1 }}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={(event) =>
          measure({ offset: event.nativeEvent.contentOffset.y })
        }
        onLayout={(event) =>
          measure({ viewport: event.nativeEvent.layout.height })
        }
        onContentSizeChange={(_, height) => measure({ content: height })}
      >
        {children}
      </ScrollView>
      {edges.above ? (
        <View
          pointerEvents="none"
          testID="dock-card-more-above"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: FADE_TOP,
            experimental_backgroundImage: fade("top"),
          }}
        />
      ) : null}
      {edges.below ? (
        <View
          pointerEvents="none"
          testID="dock-card-more-below"
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            height: FADE_BOTTOM,
            experimental_backgroundImage: fade("bottom"),
          }}
        />
      ) : null}
    </View>
  );
}

/** Why the last answer didn't go, as the card says it. */
type Trouble =
  | { kind: "lost" }
  | { kind: "changed" }
  | { kind: "failed"; message: string }
  | null;

export function RequestCard({
  request,
  source,
  paint,
  replyBegun,
  room,
  windowHeight,
  onReply,
  onOpenConversation,
  onTyping,
  write = answerRequest,
}: {
  request: BotRequest;
  /** Where it comes from, said above it: its work's title, or the asking Bot's name. */
  source: string;
  /** The asking Bot's finish, for the scheme shown. */
  paint: FinishPaint;
  /** Whether a reply to it was begun and not sent, so the way back to it says Resume. */
  replyBegun: boolean;
  /** The dock's room for a card (`dockRoom`), and the window's height it may grow toward (`cardRoom`). */
  room: number;
  windowHeight: number;
  onReply: () => void;
  /** Go to the conversation it is answered in (`answeredIn: conversation`). */
  onOpenConversation: (request: BotRequest) => void;
  /** A field of the card has the keyboard, or lost it: typing there never folds the dock. */
  onTyping?: (typing: boolean) => void;
  /** How an answer is sent: the server's, or the gallery's stand-in. */
  write?: typeof answerRequest;
}) {
  const client = useQueryClient();
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [trouble, setTrouble] = useState<Trouble>(null);
  const more = useRef<PopoverTriggerRef>(null);
  const busy = sending || checking;

  const send = (given: RequestAnswer) => {
    if (busy) return;
    setTrouble(null);
    setSending(true);
    void write(client, request, given)
      .then((outcome: WriteOutcome) => {
        if (outcome.kind === "lost") setTrouble({ kind: "lost" });
        else if (outcome.kind === "conflict")
          setTrouble(
            outcome.code === "REQUEST_CHANGED" ? { kind: "changed" } : null,
          );
        else if (outcome.kind === "failed")
          setTrouble({ kind: "failed", message: outcome.message });
      })
      .finally(() => setSending(false));
  };
  const check = () => {
    setChecking(true);
    void checkAgain(client, request)
      .then(() => setTrouble(null))
      // Still no word: the card keeps saying so, and nothing is sent again.
      .catch(() => undefined)
      .finally(() => setChecking(false));
  };

  const answerHere =
    request.answeredIn !== "conversation" &&
    request.canAnswer &&
    trouble?.kind !== "lost";
  const action = request.approval?.action as ApprovalActionWords | undefined;
  const card =
    request.kind === "approval" && action ? approvalCard(action) : null;
  const reason =
    request.kind === "approval" && action ? approvalCaption(action) : undefined;
  const decisions =
    request.kind === "approval" ? approvalDecisions(request) : { more: [] };
  const parts = request.question?.parts;
  const severalParts = request.kind === "question" && (parts?.length ?? 0) > 1;
  const pausedLine =
    request.kind === "run_limit"
      ? (request.pausedRun?.summary ?? undefined)
      : undefined;
  const choicesClass = cn(
    "flex-row flex-wrap items-center",
    request.kind === "approval" ? "mt-[7px] gap-[7px]" : "mt-3 gap-[5px]",
  );

  const said = leadOf(request.subject);
  const saidUnder = askedUnder(request);

  // The dock draws a card again for a new version (its key), so the parts a form holds never change under it.
  const partsForm = usePartsForm(parts ?? []);
  const partsHere = Boolean(answerHere && severalParts && parts);
  const questionParts = partsHere ? (
    <QuestionParts
      form={partsForm}
      paint={paint}
      disabled={busy}
      onTyping={onTyping}
    />
  ) : null;

  /*
   * A card taller than the dock's room keeps its controls whole: only what it says scrolls in the room the dock
   * gives it, and every control below stays put and whole (a question in parts' choices, Other, its field and its
   * send among them), as the web app's dock pins them. Where the controls need more, the room grows (`cardRoom`).
   * A card that fits is drawn as before.
   */
  // Where the card's last control ends, as laid out: it never shrinks, so with the body's shown height it gives what
  // the card keeps whatever the room, even while the room is too small for it (the card's own 4 below added).
  const [end, setEnd] = useState(0);
  const [body, setBody] = useState({ viewport: 0, content: 0 });
  const maxHeight = cardRoom({
    room,
    keep: end + 4 - body.viewport,
    said: body.content,
    window: windowHeight,
  });
  return (
    <View
      accessibilityLabel={plainMarkdown(request.subject)}
      className="shrink py-1"
      style={{ maxHeight }}
    >
      {/* Where it comes from stays put above what it says, as the web app's dock keeps its source line. */}
      <View className="mb-[9px] flex-row items-center gap-1.5">
        <AccentIcon icon={requestMark(request)} color={paint.accent} />
        <Text
          numberOfLines={2}
          tone="muted"
          className="flex-1 font-medium text-[12.5px] leading-4"
        >
          {source}
        </Text>
      </View>
      <FadingBody onSizes={setBody}>
        <Text
          accessibilityRole="header"
          className="font-semibold text-[15px] leading-[21px]"
        >
          {plainMarkdown(said.lead)}
        </Text>
        {/*
         * What the Bot wrote, drawn as the chat draws its reply (line breaks, lists, bold), as the web
         * app's dock. The server gives a question's words whole as the subject: its first paragraph
         * heads the card in plain words, and the rest (a list of the choices, say) is drawn here, with
         * the message after it.
         */}
        {saidUnder ? (
          <View className="mt-1">
            <BotMarkdown size="card" text={saidUnder} />
          </View>
        ) : null}
        {pausedLine ? (
          <View className="mt-1">
            <BotMarkdown size="card-muted" text={pausedLine} />
          </View>
        ) : null}
        {card ? (
          <View className="mt-2">
            <ApprovalLines card={card} />
          </View>
        ) : null}
        {/* Why it asks, as the design's `.decisionReason`: 13px on a 1.5 line, muted, 7px over and 4px under. */}
        {reason ? (
          <Text
            tone="muted"
            className="mt-[7px] mb-1 text-[13px] leading-[19.5px]"
          >
            {reason}
          </Text>
        ) : null}
      </FadingBody>
      <View
        onLayout={(event) =>
          setEnd(event.nativeEvent.layout.y + event.nativeEvent.layout.height)
        }
      >
        {questionParts}

        {request.answeredIn === "conversation" ? (
          <View className={choicesClass}>
            <ChoiceButton
              label="Answer in the conversation"
              paint={paint}
              onPress={() => onOpenConversation(request)}
            />
          </View>
        ) : partsHere ? (
          <PartsNav
            form={partsForm}
            paint={paint}
            disabled={busy}
            onAnswered={(text) => send({ response: text })}
          />
        ) : answerHere && request.kind === "approval" ? (
          <View className={choicesClass} accessibilityRole="radiogroup">
            {decisions.primary ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: busy, busy: sending }}
                disabled={busy}
                onPress={() =>
                  decisions.primary &&
                  send({ decision: decisions.primary.decision })
                }
                className={cn(
                  HIT,
                  "rounded-[3px] px-3 py-2 active:opacity-80",
                  busy && "opacity-60",
                )}
                style={{ backgroundColor: paint.textFill }}
              >
                <Text
                  className="font-semibold text-[13.5px] leading-4"
                  style={{ color: paint.arrow }}
                >
                  {decisions.primary.label}
                </Text>
              </Pressable>
            ) : null}
            {decisions.deny ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: busy }}
                disabled={busy}
                onPress={() =>
                  decisions.deny && send({ decision: decisions.deny.decision })
                }
                className={cn(
                  HIT,
                  "rounded-[3px] px-3 py-2 active:bg-fill",
                  busy && "opacity-60",
                )}
              >
                <Text className="font-semibold text-[13.5px] leading-4">
                  {decisions.deny.label}
                </Text>
              </Pressable>
            ) : null}
            {decisions.more.length > 0 ? (
              // At the row's end, past Deny, as the design's `.permMore` (`margin-inline-start: auto`). On the
              // popover's own view, the row's child: on the trigger inside it, the margin has no room to take.
              <Popover className="ml-auto">
                <Popover.Trigger asChild ref={more}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="More approval options"
                    disabled={busy}
                    className={cn(HIT, "w-11 rounded-[3px] active:bg-fill")}
                  >
                    <Icon icon={IconDots} size={18} color="accent-muted" />
                  </Pressable>
                </Popover.Trigger>
                <Popover.Portal unstable_accessibilityContainerViewIsModal>
                  <Popover.Overlay
                    accessible={false}
                    className="bg-transparent"
                  />
                  <Popover.Content
                    presentation="popover"
                    placement="top"
                    align="end"
                    offset={4}
                    width={240}
                    className="rounded-xl border border-border bg-overlay p-1.5 shadow-lg"
                    background={null}
                  >
                    {decisions.more.map((one) => (
                      <Pressable
                        key={one.decision}
                        accessibilityRole="button"
                        onPress={() => {
                          more.current?.close();
                          send({ decision: one.decision });
                        }}
                        className="min-h-11 flex-row items-center rounded-lg px-2.5 active:bg-fill"
                      >
                        <Text className="font-medium text-sm">{one.label}</Text>
                      </Pressable>
                    ))}
                  </Popover.Content>
                </Popover.Portal>
              </Popover>
            ) : null}
          </View>
        ) : answerHere && request.kind === "run_limit" ? (
          <View className={choicesClass}>
            {runChoices(request).map((one) => (
              <ChoiceButton
                key={one.choice}
                label={one.label}
                paint={paint}
                disabled={busy}
                onPress={() => send({ choice: one.choice })}
              />
            ))}
          </View>
        ) : answerHere ? (
          <View className={choicesClass}>
            {(request.options ?? []).map((option) => (
              <ChoiceButton
                key={option}
                label={option}
                paint={paint}
                disabled={busy}
                onPress={() => send({ response: option })}
              />
            ))}
            {/* The design's pencil right after the answers, its words for a screen reader only, as the web app's at a
              phone's width: it opens the one reply the message box writes, never a second field. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={replyBegun ? "Resume reply" : "Write a reply"}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={onReply}
              className={cn(
                HIT,
                "w-11 rounded-[3px] active:bg-fill",
                busy && "opacity-50",
              )}
            >
              <Icon icon={IconPencil} size={16} color="accent-muted" />
            </Pressable>
          </View>
        ) : null}

        {trouble?.kind === "lost" ? (
          <View accessibilityRole="alert" className="mt-2 gap-1.5">
            <Text tone="danger" className="text-[13px] leading-[18px]">
              Your answer may not have arrived. Check before you answer again.
            </Text>
            <View className="flex-row">
              <ChoiceButton
                label={checking ? "Checking…" : "Check again"}
                paint={paint}
                disabled={checking}
                onPress={check}
              />
            </View>
          </View>
        ) : trouble?.kind === "changed" ? (
          <Text
            accessibilityRole="alert"
            tone="danger"
            className="mt-2 text-[13px] leading-[18px]"
          >
            This request changed. Review it again.
          </Text>
        ) : trouble?.kind === "failed" ? (
          <Text
            accessibilityRole="alert"
            tone="danger"
            className="mt-2 text-[13px] leading-[18px]"
          >
            {trouble.message}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** An icon in a Bot's finish colour: the one place the dock paints an icon by style. */
export function AccentIcon({
  icon: Glyph,
  color,
  size = 15,
}: {
  icon: TablerIcon;
  color: string;
  size?: number;
}) {
  return (
    <Glyph size={size} color={color} strokeWidth={1.75} accessible={false} />
  );
}
