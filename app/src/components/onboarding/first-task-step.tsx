import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LayoutGroup, motion, useReducedMotionConfig } from "motion/react";
import * as React from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconArrowUp } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Item } from "@/components/ui/item";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { fallbackBot } from "@/lib/channels/start";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureOf } from "@/lib/load-failure";
import { firstTaskSuggestions } from "@/lib/onboarding/first-task";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";
import { Reveal, Stage } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

const GREETING = "Welcome! Let's create your first task";
/** How long the greeting stays in the middle once said, before the Bot moves to the top. */
const HOLD_MS = 700;
/** How long the move to the top takes. */
const MOVE_S = 0.5;

/**
 * Your first task. The starter Bot (the one home offers its starter tasks to: General Assistant on
 * a team OpenBot, the Personal Assistant on OpenBot Desktop), its orb and own name large in the
 * middle with "Welcome! Let's create your first task" in a bubble. Then the Bot moves to the top as
 * in a conversation, up to three suggestions come in, and last a box for something else.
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
  const connections = useQuery(connectionsQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const navigate = useNavigate();

  /** 0: the Bot and the greeting in the middle; 1: at the top; 2: suggestions; 3: the box. */
  const [phase, setPhase] = React.useState(reduce ? 3 : 0);
  const [said, setSaid] = React.useState(reduce);
  React.useEffect(() => {
    if (!said || phase !== 0) return;
    const timer = setTimeout(() => setPhase(1), HOLD_MS);
    return () => clearTimeout(timer);
  }, [said, phase]);
  React.useEffect(() => {
    if (phase !== 1) return;
    const timer = setTimeout(() => setPhase(2), MOVE_S * 1000);
    return () => clearTimeout(timer);
  }, [phase]);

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

  const middle = phase === 0;
  return (
    <Stage>
      <LayoutGroup>
        <div
          className={cn(
            "flex flex-col gap-6",
            middle && "min-h-[60dvh] justify-center",
          )}
        >
          <motion.div
            className={cn(
              "flex items-center gap-3",
              middle && "flex-col text-center",
            )}
            layout={!reduce}
            transition={{ duration: MOVE_S }}
          >
            {bot ? (
              <BotOrb
                name={bot.name}
                seed={bot.avatarSeed}
                size={middle ? 72 : 40}
              />
            ) : null}
            {bot ? (
              <motion.span
                className={cn("font-medium", middle ? "text-2xl" : "text-base")}
                layout={!reduce ? "position" : false}
              >
                {bot.name}
              </motion.span>
            ) : null}
          </motion.div>
          <motion.div
            className={cn(
              "rounded-xl bg-muted px-4 py-3",
              middle ? "self-center text-xl" : "self-start text-base",
            )}
            layout={!reduce}
            transition={{ duration: MOVE_S }}
          >
            <TextEffect
              as="h1"
              className="font-normal"
              onDone={() => setSaid(true)}
              text={GREETING}
            />
          </motion.div>
          {phase >= 2 ? (
            <Reveal onShown={() => setPhase(3)}>
              <div className="flex flex-col gap-2" data-first-task>
                {suggestions.map((task) => (
                  <Item
                    className="bg-card text-left text-base"
                    key={task.text}
                    render={
                      <button
                        disabled={busy}
                        onClick={() => go(task.text)}
                        type="button"
                      />
                    }
                    variant="outline"
                  >
                    {task.text}
                  </Item>
                ))}
              </div>
            </Reveal>
          ) : null}
          {phase >= 3 ? (
            <Reveal>
              <form
                className="flex items-center gap-2"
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
          ) : null}
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </LayoutGroup>
    </Stage>
  );
}
