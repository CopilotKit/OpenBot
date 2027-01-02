import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  animate,
  type MotionValue,
  motion,
  useMotionValue,
  useReducedMotionConfig,
} from "motion/react";
import * as React from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { Composer, toAgentOptions } from "@/components/channels/composer";
import { NAMED_CONTROL } from "@/components/channels/composer/frame";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import {
  ComposerColumn,
  transcriptColumn,
} from "@/components/channels/conversation-columns";
import { DecisionCard } from "@/components/decisions/decision-card";
import { FrameSkeleton } from "@/components/layout/app-frame-skeleton";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { fallbackBot } from "@/lib/channels/start";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesign,
} from "@/lib/deployment/queries";
import { type Failure, failureOf } from "@/lib/load-failure";
import { usePickedBotModel, usePickerCatalogue } from "@/lib/models/run-model";
import { newId } from "@/lib/new-id";
import {
  currentOnboardingAttempt,
  ONBOARDING_VERSION,
} from "@/lib/onboarding/attempt";
import { firstTaskSuggestions } from "@/lib/onboarding/first-task";
import {
  type Box,
  middlePlaces,
  type Place,
  WHO_SCALE,
} from "@/lib/onboarding/first-task-move";
import { asValue, trackOnboarding } from "@/lib/onboarding/telemetry";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { CONVERSATIONS } from "@/lib/sections";
import { readSettled } from "@/lib/settled-read";
import { cn } from "@/lib/utils";
import { ActivityRows } from "./activity-rows";
import { FirstVisitTaskStep } from "./first-visit-task";
import { useSetup } from "./setup-context";
import { Part, Reveal, SETTLE_EASE } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

/** The Bot fades in over this, in the middle. */
const WHO_IN_S = 0.6;
/** The greeting's bubble comes this long after the Bot, and its words 0.3s after that. */
const GREETING_AFTER_S = 0.7;
const WORDS_AFTER_S = GREETING_AFTER_S + 0.3;
/** How long the greeting stays in the middle once said, before the pair travels. */
const HOLD_MS = 900;
/** How long the travel to the conversation's places takes. */
const MOVE_S = 0.8;
/** How long the app's frame takes to come up around the pair as they travel. */
const FRAME_IN_S = 0.7;

/**
 * Where the step is: 0 the Bot and the greeting in the middle, 1 travelling to their places, 2 the
 * suggestions come in, 3 the box comes in. With "reduce motion" it opens at 3.
 */
type Phase = 0 | 1 | 2 | 3;

/** A piece's place as motion values: a move and one scale, from its top left corner. */
type Placed = {
  x: MotionValue<number>;
  y: MotionValue<number>;
  scale: MotionValue<number>;
};

function usePlaced(): Placed {
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const scale = useMotionValue(1);
  // One object for the step's life, so effects that move it don't start again on every render.
  return React.useMemo(() => ({ x, y, scale }), [x, y, scale]);
}

function put(piece: Placed, place: Place) {
  piece.x.set(place.x);
  piece.y.set(place.y);
  piece.scale.set(place.scale);
}

/** Where an element sits on the page, by layout alone: no transform counts. */
function pageOffset(element: HTMLElement): { left: number; top: number } {
  let left = 0;
  let top = 0;
  let at: HTMLElement | null = element;
  while (at) {
    left += at.offsetLeft;
    top += at.offsetTop;
    at = at.offsetParent as HTMLElement | null;
  }
  return { left, top };
}

/** Where an element sits in `root`, by layout alone: its own transform and its ancestors' don't count. */
function boxIn(element: HTMLElement, root: HTMLElement): Box {
  let left = 0;
  let top = 0;
  let at: HTMLElement | null = element;
  while (at && at !== root) {
    left += at.offsetLeft;
    top += at.offsetTop;
    at = at.offsetParent as HTMLElement | null;
  }
  return {
    left,
    top,
    width: element.offsetWidth,
    height: element.offsetHeight,
  };
}

/**
 * Your first task, LAID OUT AS A CONVERSATION FROM THE FIRST FRAME. The starter Bot (the one home
 * offers its starter tasks to: General Assistant on a team OpenBot, the Personal Assistant on
 * OpenBot Desktop) at the top, followed by a greeting, a setup recap, up to three suggestions
 * in one card, and the composer at the foot. The sidebar appears after setup.
 *
 * Every part has its place from the start (`Part`), so nothing already on screen moves when the
 * next comes in, and a part not yet in can't be pressed or reached with Tab.
 *
 * A suggestion, or what was typed, finishes onboarding and hands the words to home in router state
 * (`useFirstTaskHandOff`), which sends them to that Bot the way it sends a starter task, so the
 * conversation opens in the app as any other. Once: a second press while the first is on its way
 * does nothing. A completion that fails says so here and leaves everything usable.
 *
 * In the new design (`useRedesign`) it is the first visit's last step instead, in its card
 * (`FirstVisitTaskStep`): a gate never draws the app's rails behind it, not even as placeholders.
 */
export function FirstTaskStep(props: StepProps) {
  const redesign = useRedesign();
  return redesign ? (
    <FirstVisitTaskStep {...props} />
  ) : (
    <TodayFirstTaskStep {...props} />
  );
}

function TodayFirstTaskStep({ finish }: StepProps) {
  const setup = useSetup();
  const name = setup?.identity.name?.trim().split(/\s+/)[0];
  const greetingText = name ? `You're all set, ${name}.` : "You're all set.";
  const reduce = useReducedMotionConfig() ?? false;
  const agents = useQuery(agentListQueryOptions());
  const bot = fallbackBot(agents.data);
  /*
   * WAITS FOR THE BOTS LIST, answered or failed. The Bot and the greeting are a pair in the
   * middle, so a Bot that arrived while they played would snap the greeting down, or push the
   * conversation down after the move. Until then both hold their places, unseen and unplayed.
   */
  const answered = readSettled(agents);
  const connections = useQuery(connectionsQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const navigate = useNavigate();

  const [phase, setPhase] = React.useState<Phase>(reduce ? 3 : 0);
  /** The app's frame around the conversation shows from the move on. */
  const framed = phase >= 1;

  /*
   * THE MOVE: A PLACE AND ONE SCALE, NEVER A STRETCH. The Bot and the greeting are laid out in
   * their places in the conversation from the first frame, and in the middle they are only moved
   * there and scaled, by the same factor on both axes, from their top left corner
   * (`middlePlaces`). Then each travels back to no transform. Measured by layout, before the first
   * paint and again whenever a size changes while they wait in the middle.
   */
  const root = React.useRef<HTMLDivElement>(null);
  const whoRef = React.useRef<HTMLDivElement>(null);
  const whoColumn = React.useRef<HTMLDivElement>(null);
  const greetingRef = React.useRef<HTMLDivElement>(null);
  const who = usePlaced();
  const greeting = usePlaced();
  /*
   * THE BOT IN THE MIDDLE, DRAWN AT ITS SIZE THERE, NOT BLOWN UP. Scaled 2.5 times by a transform,
   * the header's 22px orb and small name are a small picture stretched: a soft name and a blocky
   * orb, worst in WebKit (OpenBot Desktop, Safari), which keeps a layer's pixels from before its
   * scale. So while the pair waits in the middle a copy drawn larger (a zoom, which lays it out at
   * that size) stands in the Bot's place, and the Bot itself, scaled and unseen under it, takes
   * over only to travel. Where it sits in `root`, and how much larger; null until placed.
   */
  const [whoInMiddle, setWhoInMiddle] = React.useState<{
    left: number;
    top: number;
    zoom: number;
  } | null>(null);
  React.useLayoutEffect(() => {
    // Placed once the Bots list has answered, so the Bot, if there is one, is in the pair.
    if (phase !== 0 || !answered) return;
    const place = () => {
      const stage = root.current;
      const said = greetingRef.current;
      if (!stage || !said) return;
      /*
       * THE MIDDLE OF THE SCREEN, NOT OF THE PAGE'S PANEL: the app's frame around it is still
       * unseen, so the pair is centered on what the person sees.
       */
      const page = pageOffset(stage);
      const whoBox = whoRef.current ? boxIn(whoRef.current, stage) : null;
      const places = middlePlaces({
        stage: {
          left: -page.left,
          top: -page.top,
          width: window.innerWidth,
          height: window.innerHeight,
        },
        who: whoBox,
        greeting: boxIn(said, stage),
        whoScale: WHO_SCALE,
      });
      if (places.who) put(who, places.who);
      put(greeting, places.greeting);
      const middle =
        whoBox && places.who
          ? {
              left: whoBox.left + places.who.x,
              top: whoBox.top + places.who.y,
              zoom: places.who.scale,
            }
          : null;
      setWhoInMiddle((was) =>
        was &&
        middle &&
        was.left === middle.left &&
        was.top === middle.top &&
        was.zoom === middle.zoom
          ? was
          : middle,
      );
    };
    place();
    /*
     * Placed again whenever the screen or either piece changes size while they wait: a window
     * resized, a web font that arrives and widens the words, a Bot that arrives and makes it a
     * pair (its column, empty until then, grows).
     */
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    for (const element of [
      root.current,
      whoColumn.current,
      whoRef.current,
      greetingRef.current,
    ])
      if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [phase, answered, who, greeting]);

  const middleCopy = phase === 0 ? whoInMiddle : null;

  const [said, setSaid] = React.useState(false);
  React.useEffect(() => {
    if (!said || phase !== 0) return;
    const timer = setTimeout(() => setPhase(1), HOLD_MS);
    return () => clearTimeout(timer);
  }, [said, phase]);
  React.useEffect(() => {
    if (phase !== 1) return;
    const travel = { duration: MOVE_S, ease: SETTLE_EASE };
    const moves = [who, greeting].flatMap((piece) => [
      animate(piece.x, 0, travel),
      animate(piece.y, 0, travel),
      animate(piece.scale, 1, travel),
    ]);
    // A timer, not the animation's end, as for every step: a background tab still gets there.
    const timer = setTimeout(() => setPhase(2), MOVE_S * 1000);
    return () => {
      clearTimeout(timer);
      for (const move of moves) move.stop();
    };
  }, [phase, who, greeting]);

  const suggestions = firstTaskSuggestions({
    connected: (connections.data?.connections ?? [])
      .filter((row) => row.revoked !== true)
      .map((row) => row.serverId),
    botComputers: deployment.data?.botComputers !== false,
    generativeUi: deployment.data?.generativeUi !== false,
  });

  const [busy, setBusy] = React.useState(false);
  const going = React.useRef(false);
  const [error, setError] = React.useState<Failure | null>(null);
  const go = (text: string, typed: boolean) => {
    const words = text.trim();
    // Home runs it as it opens: the press is where the card is checked, as the message box does.
    if (going.current || words === "" || stopIfNeedsCard()) return;
    going.current = true;
    setBusy(true);
    setError(null);
    /*
     * Onboarding's analytics: a suggestion, named by our own words for it (`triage_my_inbox`) and
     * its place in the list, or something typed, of which only how many words it had is sent.
     */
    const picked = typed
      ? -1
      : suggestions.findIndex((task) => task.text === words);
    const attempt = currentOnboardingAttempt();
    const runId = newId();
    void trackOnboarding("task", "sent", {
      runId,
      source: typed ? "typed" : "suggestion",
      suggestionsOffered: Math.min(suggestions.length, 10),
      ...(typed
        ? { wordCount: Math.min(words.split(/\s+/).length, 10_000) }
        : picked >= 0 && picked < 10
          ? {
              suggestion: asValue(suggestions[picked]?.text ?? ""),
              suggestionIndex: picked,
            }
          : {}),
    });
    finish(
      () =>
        void navigate({
          to: "/",
          state: {
            firstTask: words,
            // The Bot this step showed: home sends to exactly it.
            firstTaskBot: bot?.id,
            firstTaskRun: {
              runId,
              onboardingAttemptId: attempt?.id,
              onboardingVersion: ONBOARDING_VERSION,
            },
          } as never,
        }),
      // Already drawn as the app: the app takes its place, with no fade to an empty page.
      { fade: false },
    ).catch((thrown: unknown) => {
      going.current = false;
      setBusy(false);
      setError(failureOf(thrown, "Couldn't finish setting up. Try again."));
    });
  };

  // The first Bot's list: only the models it allows, where Bot Admin narrows it.
  const models = usePickerCatalogue({ botId: bot?.id });
  const starter = bot ? toAgentOptions([bot])[0] : undefined;
  const model = usePickedBotModel(models.data, agents.data, bot);

  return (
    /*
     * INSIDE THE APP'S FRAME, AS A PLACEHOLDER: the strip and the Conversations panel as the app
     * draws them while it loads (`FrameSkeleton`), unseen while the Bot and the greeting play in the
     * middle, and fading in as they travel to their places. When the first task is sent the real
     * frame takes the placeholder's place, so only its rows fill in.
     */
    <FrameSkeleton
      busy={false}
      // Still, not pulsing: nothing here is loading, the frame only stands for the app.
      className="[&_[data-slot=skeleton]]:animate-none"
      insetClassName="overflow-visible"
      section={CONVERSATIONS}
    >
      <div
        className="relative flex h-full min-h-0 flex-col"
        data-first-task-phase={phase}
        ref={root}
      >
        {/*
         * THE FRAME UNSEEN UNTIL THE MOVE: a sheet of the page's own background over the whole
         * screen, under the Bot and the greeting, which fades away as they travel, so the app's
         * frame (and the panel's edge) come up around them rather than being there from the start.
         */}
        <motion.div
          animate={{ opacity: framed ? 0 : 1 }}
          aria-hidden
          className="pointer-events-none fixed inset-0 z-10 bg-background"
          initial={false}
          transition={{ duration: reduce ? 0 : FRAME_IN_S, ease: "easeOut" }}
        />
        {/*
         * THE CONVERSATION'S HEADER: the Bot's orb and name, small, at its left, as a conversation
         * draws them (`routes/_authed/_app/channel/$channelId.tsx`).
         */}
        <div
          className="flex min-h-12 items-center border-border border-b px-3 py-2"
          ref={whoColumn}
        >
          {bot ? (
            <motion.div
              animate={{ opacity: answered ? 1 : 0 }}
              className="relative z-20 flex min-w-0 items-center gap-1.5"
              data-first-task-who=""
              initial={reduce ? false : { opacity: 0 }}
              ref={whoRef}
              style={{
                ...who,
                transformOrigin: "0 0",
                // Unseen while its copy, drawn at the size, stands in its place in the middle.
                visibility: middleCopy ? "hidden" : undefined,
              }}
              transition={{ duration: WHO_IN_S, ease: "easeOut" }}
            >
              <span
                className="grid shrink-0 place-items-center"
                data-first-task-orb=""
              >
                <BotOrb
                  finish={bot.finish}
                  name={bot.name}
                  seed={bot.avatarSeed}
                  size={22}
                />
              </span>
              <span className="min-w-0 text-sm tracking-tight">{bot.name}</span>
            </motion.div>
          ) : null}
        </div>
        {bot && middleCopy ? (
          <motion.div
            animate={{ opacity: answered ? 1 : 0 }}
            className="pointer-events-none absolute z-20"
            data-first-task-who-middle=""
            initial={{ opacity: 0 }}
            style={{ left: middleCopy.left, top: middleCopy.top }}
            transition={{ duration: WHO_IN_S, ease: "easeOut" }}
          >
            {/* Zoomed inside, so the zoom never scales the place above. */}
            <div
              className="flex min-w-0 items-center gap-1.5"
              style={{ zoom: middleCopy.zoom }}
            >
              <span className="grid shrink-0 place-items-center">
                <BotOrb
                  drawnAt={22 * middleCopy.zoom}
                  finish={bot.finish}
                  name={bot.name}
                  seed={bot.avatarSeed}
                  size={22}
                />
              </span>
              <span className="min-w-0 whitespace-nowrap text-sm tracking-tight">
                {bot.name}
              </span>
            </div>
          </motion.div>
        ) : null}
        {/* Not a scroll box while the greeting travels through it: it would scroll, or cut it. */}
        <div
          className={cn(
            "min-h-0 flex-1",
            phase >= 2 ? "overflow-y-auto" : "overflow-visible",
          )}
        >
          <div
            className={cn(
              transcriptColumn,
              "flex flex-col items-start gap-4 pt-6",
            )}
          >
            {/* The Bot's words, as a conversation draws a Bot's reply: plain text, no bubble. */}
            <Part shown={answered}>
              <motion.div
                animate={{ opacity: answered ? 1 : 0 }}
                className="relative z-20 w-fit max-w-full"
                data-first-task-greeting=""
                initial={reduce ? false : { opacity: 0 }}
                ref={greetingRef}
                style={{ ...greeting, transformOrigin: "0 0" }}
                transition={{
                  duration: WHO_IN_S,
                  ease: "easeOut",
                  delay: GREETING_AFTER_S,
                }}
              >
                <TextEffect
                  as="h1"
                  className="font-normal text-base"
                  delay={reduce ? 0 : WORDS_AFTER_S}
                  onDone={() => setSaid(true)}
                  text={greetingText}
                />
              </motion.div>
            </Part>
            {/* The suggestions, as the card a Bot asks a question with. */}
            <Part shown={phase >= 2}>
              <Reveal
                className="flex w-full flex-col gap-4"
                onShown={() => setPhase((at) => Math.max(at, 3) as Phase)}
              >
                <div className="flex flex-col gap-4" data-setup-recap="">
                  {setup?.rows.length ? (
                    <ActivityRows rows={setup.rows} />
                  ) : null}
                  <p>Give me a task and you can follow my work here.</p>
                </div>
                <div data-first-task="">
                  <DecisionCard
                    caption="Or write a task of your own below."
                    // As wide as the conversation's column, as the message box under it is.
                    className="my-0 max-w-none"
                    error={error}
                    /*
                     * The card picks its first row when it mounts, which can be before the
                     * connected apps answer and put their task first: a new list starts it again,
                     * so the first row is the picked one.
                     */
                    key={suggestions.map((task) => task.text).join("\n")}
                    onSubmit={(value) => go(value, false)}
                    options={suggestions.map((task) => ({
                      value: task.text,
                      label: task.text,
                    }))}
                    submitLabel="Start task"
                    submitting={busy}
                    title="Pick your first task"
                  />
                </div>
              </Reveal>
            </Part>
          </div>
        </div>
        {/* The conversation's own message box, for this Bot. */}
        <ComposerColumn>
          <Part shown={phase >= 3}>
            <Reveal>
              <div data-first-task-box="">
                <Composer
                  agents={starter ? [starter] : []}
                  className="relative mt-auto w-full"
                  // The conversation's own box, as `conversation-view.tsx` draws it.
                  compact
                  disabled={busy || !starter}
                  modelPicker={
                    <>
                      {/*
                       * The Bot this goes to, where a conversation's box has its Bot switcher (which
                       * needs a conversation to switch). And the Bot's own model: a pick here would not
                       * reach the conversation, so both show and wait for the conversation.
                       */}
                      {bot ? (
                        <Button
                          className={cn(
                            NAMED_CONTROL,
                            "h-8 gap-1 px-2 font-normal text-muted-foreground",
                          )}
                          disabled
                          size="sm"
                          type="button"
                          variant="ghost"
                        >
                          <span className="flex shrink-0">
                            <BotOrb
                              finish={bot.finish}
                              name={bot.name}
                              seed={bot.avatarSeed}
                              size={16}
                            />
                          </span>
                          <span className="min-w-0 max-w-32 truncate text-left">
                            {bot.name}
                          </span>
                        </Button>
                      ) : null}
                      <ModelPicker
                        catalogue={models.data}
                        defaultModel={model.defaultModel}
                        defaultPick={model.defaultPick}
                        disabled
                        onChange={model.choose}
                        value={model.value}
                      />
                    </>
                  }
                  onSubmit={(draft) => go(draft.text, true)}
                  placeholder="What would you like me to do?"
                />
              </div>
            </Reveal>
          </Part>
        </ComposerColumn>
      </div>
    </FrameSkeleton>
  );
}
