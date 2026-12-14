import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { motion, useReducedMotionConfig } from "motion/react";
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
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";
import { brandMark } from "./brand-marks";
import { DesktopDragStrip, Part, Reveal } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

const GREETING = "Welcome! Let's create your first task";

/**
 * Where the step is: 1 the Bot and the greeting in their places, 2 the suggestions come in, 3 the
 * box comes in. With "reduce motion" it opens at 3.
 */
type Phase = 1 | 2 | 3;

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
  const connections = useQuery(connectionsQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const navigate = useNavigate();

  const [phase, setPhase] = React.useState<Phase>(reduce ? 3 : 1);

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
    <div className="flex h-dvh flex-col pt-10" data-first-task-phase={phase}>
      <DesktopDragStrip />
      <div className={transcriptColumn}>
        {bot ? (
          <motion.div
            className="flex w-fit max-w-full items-center gap-5 pt-4 pb-2"
            data-first-task-who=""
          >
            <span
              className="grid shrink-0 place-items-center"
              data-first-task-orb=""
            >
              <BotOrb name={bot.name} seed={bot.avatarSeed} size={96} />
            </span>
            <span className="min-w-0 truncate font-bold text-3xl tracking-tight">
              {bot.name}
            </span>
          </motion.div>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(transcriptColumn, "flex flex-col items-start gap-4")}
        >
          <motion.div
            className="w-fit max-w-full rounded-xl bg-muted px-4 py-3"
            data-first-task-greeting=""
          >
            <TextEffect
              as="h1"
              className="font-normal text-base"
              onDone={() => setPhase((at) => (at < 2 ? 2 : at))}
              text={GREETING}
            />
          </motion.div>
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
                    {task.text}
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
