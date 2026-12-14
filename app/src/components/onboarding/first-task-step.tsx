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
import {
  ComposerColumn,
  transcriptColumn,
} from "@/components/channels/conversation-columns";
import { IconArrowUp } from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Item } from "@/components/ui/item";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { fallbackBot } from "@/lib/channels/start";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureOf } from "@/lib/load-failure";
import { firstTaskSuggestions } from "@/lib/onboarding/first-task";
import {
  type Box,
  middlePlaces,
  type Place,
} from "@/lib/onboarding/first-task-move";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";
import { brandMark } from "./brand-marks";
import { DesktopDragStrip, Part, Reveal, SETTLE_EASE } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

const GREETING = "Welcome! Let's create your first task";
/** The Bot fades in over this, in the middle. */
const WHO_IN_S = 0.6;
/** The greeting's bubble comes this long after the Bot, and its words 0.3s after that. */
const GREETING_AFTER_S = 0.7;
const WORDS_AFTER_S = GREETING_AFTER_S + 0.3;
/** How long the greeting stays in the middle once said, before the pair travels. */
const HOLD_MS = 900;
/** How long the travel to the conversation's places takes. */
const MOVE_S = 0.8;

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
 * OpenBot Desktop) at the top, introduced as a conversation introduces it; "Welcome! Let's create
 * your first task" under it where a message sits; up to three suggestions in one card; and the box
 * for something else at the foot, in the composer's column. No sidebar: that comes with the app.
 *
 * Every part has its place from the start (`Part`), so nothing already on screen moves when the
 * next comes in, and a part not yet in can't be pressed or reached with Tab.
 *
 * A suggestion, or what was typed, finishes onboarding and hands the words to home in router state
 * (`useFirstTaskHandOff`), which sends them to that Bot the way it sends a starter task, so the
 * conversation opens in the app as any other. Once: a second press while the first is on its way
 * does nothing. A completion that fails says so here and leaves everything usable.
 */
export function FirstTaskStep({ finish }: StepProps) {
  const reduce = useReducedMotionConfig() ?? false;
  const agents = useQuery(agentListQueryOptions());
  const bot = fallbackBot(agents.data);
  /*
   * WAITS FOR THE BOTS LIST, answered or failed. The Bot and the greeting are a pair in the
   * middle, so a Bot that arrived while they played would snap the greeting down, or push the
   * conversation down after the move. Until then both hold their places, unseen and unplayed.
   */
  const answered = !agents.isPending;
  const connections = useQuery(connectionsQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const navigate = useNavigate();

  const [phase, setPhase] = React.useState<Phase>(reduce ? 3 : 0);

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
  React.useLayoutEffect(() => {
    if (phase !== 0) return;
    const place = () => {
      const stage = root.current;
      const said = greetingRef.current;
      if (!stage || !said) return;
      const places = middlePlaces({
        stage: {
          left: 0,
          top: 0,
          width: stage.clientWidth,
          height: stage.clientHeight,
        },
        who: whoRef.current ? boxIn(whoRef.current, stage) : null,
        greeting: boxIn(said, stage),
      });
      if (places.who) put(who, places.who);
      put(greeting, places.greeting);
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
  }, [phase, who, greeting]);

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

  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const going = React.useRef(false);
  const [error, setError] = React.useState<string | null>(null);
  const go = (text: string) => {
    const words = text.trim();
    if (going.current || words === "") return;
    going.current = true;
    setBusy(true);
    setError(null);
    finish(
      () => void navigate({ to: "/", state: { firstTask: words } as never }),
    ).catch((thrown: unknown) => {
      going.current = false;
      setBusy(false);
      setError(
        failureOf(thrown, "Couldn't finish setting up. Try again.").message,
      );
    });
  };

  return (
    <div
      className="relative flex h-dvh flex-col pt-10"
      data-first-task-phase={phase}
      ref={root}
    >
      <DesktopDragStrip />
      <div className={transcriptColumn} ref={whoColumn}>
        {bot ? (
          <motion.div
            animate={{ opacity: answered ? 1 : 0 }}
            className="flex w-fit max-w-full items-center gap-5 pt-4 pb-2"
            data-first-task-who=""
            initial={reduce ? false : { opacity: 0 }}
            ref={whoRef}
            style={{ ...who, transformOrigin: "0 0" }}
            transition={{ duration: WHO_IN_S, ease: "easeOut" }}
          >
            <span
              className="grid shrink-0 place-items-center"
              data-first-task-orb=""
            >
              <BotOrb name={bot.name} seed={bot.avatarSeed} size={96} />
            </span>
            <span className="min-w-0 font-bold text-3xl tracking-tight">
              {bot.name}
            </span>
          </motion.div>
        ) : null}
      </div>
      {/* Not a scroll box while the greeting travels through it: it would scroll, or cut it. */}
      <div
        className={cn(
          "min-h-0 flex-1",
          phase >= 2 ? "overflow-y-auto" : "overflow-visible",
        )}
      >
        <div
          className={cn(transcriptColumn, "flex flex-col items-start gap-4")}
        >
          <Part shown={answered}>
            <motion.div
              animate={{ opacity: answered ? 1 : 0 }}
              className="w-fit max-w-full rounded-xl bg-muted px-4 py-3"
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
                text={GREETING}
              />
            </motion.div>
          </Part>
          <Part shown={phase >= 2}>
            <Reveal
              className="w-full max-w-sm"
              onShown={() => setPhase((at) => (at < 3 ? 3 : at))}
            >
              <Card className="flex flex-col gap-0.5 p-1.5" data-first-task="">
                {suggestions.map((task) => (
                  <Item
                    className="text-left"
                    key={task.text}
                    render={
                      <button
                        disabled={busy}
                        onClick={() => go(task.text)}
                        type="button"
                      />
                    }
                    size="sm"
                    variant="default"
                  >
                    {task.app ? (
                      <span className="flex size-5 shrink-0 items-center justify-center [&_img]:size-5">
                        <PluginLogo
                          logo={brandMark({ key: task.app })}
                          name={task.app}
                        />
                      </span>
                    ) : null}
                    {/* Its own box, so long words wrap beside the mark rather than under it. */}
                    <span className="min-w-0 flex-1">{task.text}</span>
                  </Item>
                ))}
              </Card>
            </Reveal>
          </Part>
        </div>
      </div>
      <ComposerColumn>
        <Part shown={phase >= 3}>
          <Reveal>
            <form
              className="flex items-center gap-2"
              data-first-task-box=""
              onSubmit={(event) => {
                event.preventDefault();
                go(typed);
              }}
            >
              <Input
                aria-label="Type something else"
                disabled={busy}
                onChange={(event) => setTyped(event.currentTarget.value)}
                placeholder="Type something else"
                value={typed}
              />
              <Button
                aria-label="Send"
                disabled={busy || typed.trim() === ""}
                size="icon"
                type="submit"
              >
                <IconArrowUp />
              </Button>
            </form>
          </Reveal>
        </Part>
        {error ? (
          <p className="mt-2 text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </ComposerColumn>
    </div>
  );
}
