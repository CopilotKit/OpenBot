import type { PageCapability } from "@openbot/shared/artifacts/page-protocol";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { OVER_THE_PANEL } from "@/components/artifacts/viewer/over-the-panel";
import {
  IconDatabase,
  IconPlug,
  IconSparkles,
  IconUserCircle,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { BotTypeahead, useBotPicks } from "@/components/agents/bot-typeahead";
import { IconSelector } from "@/components/icons";
import { type AgentProfile, botsByIdQueryOptions } from "@/lib/agents/queries";
import type {
  ConsentAnswer,
  ConsentInfo,
} from "@/lib/artifacts/bridge/capabilities/page-capabilities";

/**
 * What a page artifact is asking for, in the person's words: the question, the one sentence of what
 * the page gets with a yes, and the icon its row carries in Page permissions.
 */
export const CAPABILITY_WORDS: Record<
  PageCapability,
  {
    name: string;
    question: string;
    gets: string;
    icon: typeof IconDatabase;
  }
> = {
  storage: {
    name: "Save data",
    question: "Let this page save data?",
    gets: "It can keep data of yours, and data everyone who opens it shares, such as votes or a checklist. It can't see anything else you have.",
    icon: IconDatabase,
  },
  model: {
    name: "Ask the model",
    question: "Let this page ask the model?",
    gets: "It can send questions to your organization's model as you. Each one counts toward your organization's use.",
    icon: IconSparkles,
  },
  apps: {
    name: "Use your connectors",
    question: "Let this page use your connectors?",
    gets: "It can use the connectors one of your Bots uses, as you. Your organization's rules still apply, and anything that needs your approval is refused.",
    icon: IconPlug,
  },
  user: {
    name: "Know who you are",
    question: "Let this page know who you are?",
    gets: "It can see your name and picture. It never sees your email.",
    icon: IconUserCircle,
  },
};

/**
 * The question a page artifact's first ask for a capability puts to the person. A dialog because the
 * page is waiting on the answer right now, and only this person can give it.
 *
 * For apps, the person also picks which of their Bots the page acts through, so whose apps it gets;
 * the Bot that made the artifact first when they may use it. The pick is a search, as every Bot
 * picker is: the Bot that made it is read by id, the first choice otherwise is the first of the
 * person's pinned Bots (or of their Bots by name), and any other is found by typing. The list of
 * every Bot is never downloaded to fill it.
 */
export function PageConsentDialog({
  request,
  onAnswer,
}: {
  /** What the page asks for, or null with nothing to ask. */
  request: ConsentInfo | null;
  onAnswer: (answer: ConsentAnswer) => void;
}) {
  const apps = request?.capability === "apps";
  const defaultBotId =
    request?.capability === "apps" ? request.defaultBotId : null;
  const byId = useQuery(
    botsByIdQueryOptions(defaultBotId ? [defaultBotId] : []),
  );
  // A Bot the person hid is still theirs to use, but it isn't offered first, as their list leaves it out.
  const madeIt = byId.data?.find(
    (bot) => bot.id === defaultBotId && !bot.hidden,
  );
  const firstPicks = useBotPicks({
    query: "",
    untyped: "pinned-or-first",
    enabled: apps,
  });
  const [chosen, setChosen] = useState<AgentProfile | null>(null);
  const [picking, setPicking] = useState(false);
  const pickerId = useId();
  // A new question starts from its own default, never from the last answer's Bot.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on a new request alone.
  useEffect(() => {
    setChosen(null);
    setPicking(false);
  }, [request]);
  const readingDefault =
    apps && ((defaultBotId !== null && byId.isPending) || !firstPicks.bots);
  const bot = chosen ?? madeIt ?? firstPicks.bots?.[0] ?? null;
  const botId = bot?.id ?? null;

  const words = request ? CAPABILITY_WORDS[request.capability] : null;
  return (
    <Dialog
      onOpenChange={(open) => {
        // Closed without an answer (Escape, outside): the page gets no.
        if (!open && request) onAnswer({ allow: false });
      }}
      open={request !== null}
    >
      <DialogContent overlayClassName={OVER_THE_PANEL}>
        {words ? (
          <>
            <DialogHeader>
              <DialogTitle>{words.question}</DialogTitle>
              <DialogDescription>{words.gets}</DialogDescription>
            </DialogHeader>
            {apps ? (
              <DialogBody className="mt-4 flex flex-col gap-2">
                <label className="font-medium text-sm" htmlFor={pickerId}>
                  Use the connectors of
                </label>
                {readingDefault && !bot ? null : !bot ? (
                  <p className="text-muted-foreground text-sm">
                    You have no Bots yet, so there are no connectors to give it.
                  </p>
                ) : (
                  <Popover onOpenChange={setPicking} open={picking}>
                    <PopoverTrigger
                      id={pickerId}
                      render={
                        <Button
                          className="w-full justify-between font-normal"
                          variant="outline"
                        />
                      }
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <BotOrb
                          finish={bot.finish}
                          name={bot.name}
                          seed={bot.avatarSeed}
                          size={16}
                        />
                        <span className="truncate">{bot.name}</span>
                      </span>
                      <IconSelector className="size-4 shrink-0 text-muted-foreground" />
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      className="w-(--anchor-width) min-w-72 max-w-[calc(100vw-2rem)]"
                      collisionPadding={16}
                    >
                      {picking ? (
                        <BotTypeahead
                          autoFocus
                          avatar={(one) => (
                            <BotOrb
                              finish={one.finish}
                              name={one.name}
                              seed={one.avatarSeed}
                              size={20}
                            />
                          )}
                          chooseWord="Use"
                          extra={
                            madeIt
                              ? [
                                  {
                                    key: `bot-${madeIt.id}`,
                                    botId: madeIt.id,
                                    label: madeIt.name,
                                    media: (
                                      <BotOrb
                                        finish={madeIt.finish}
                                        name={madeIt.name}
                                        seed={madeIt.avatarSeed}
                                        size={20}
                                      />
                                    ),
                                    onChoose: () => {
                                      setChosen(madeIt);
                                      setPicking(false);
                                    },
                                  },
                                ]
                              : []
                          }
                          label="Bots whose connectors it can use"
                          name="Search your Bots"
                          onChoose={(one) => {
                            setChosen(one);
                            setPicking(false);
                          }}
                          unavailable={() => null}
                          variant="inline"
                        />
                      ) : null}
                    </PopoverContent>
                  </Popover>
                )}
              </DialogBody>
            ) : null}
            <DialogFooter className="mt-4">
              <Button
                onClick={() => onAnswer({ allow: false })}
                size="sm"
                variant="outline"
              >
                Don't allow
              </Button>
              <Button
                disabled={apps && !botId}
                onClick={() =>
                  onAnswer(
                    apps && botId ? { allow: true, botId } : { allow: true },
                  )
                }
                size="sm"
              >
                Allow
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The consent dialog, and the `askConsent` a page's capability host takes: each ask opens the dialog
 * and waits for the person's answer. Asks that come while one is open wait their turn.
 */
export function usePageConsent(): {
  askConsent: (info: ConsentInfo) => Promise<ConsentAnswer>;
  dialog: React.ReactNode;
} {
  const queue = useRef<
    { info: ConsentInfo; answer: (answer: ConsentAnswer) => void }[]
  >([]);
  const [current, setCurrent] = useState<ConsentInfo | null>(null);

  const askConsent = useCallback(
    (info: ConsentInfo) =>
      new Promise<ConsentAnswer>((answer) => {
        queue.current.push({ info, answer });
        if (queue.current.length === 1) setCurrent(info);
      }),
    [],
  );

  const onAnswer = useCallback((answer: ConsentAnswer) => {
    const first = queue.current.shift();
    first?.answer(answer);
    setCurrent(queue.current[0]?.info ?? null);
  }, []);

  // Unmounted with asks waiting: each gets no, so no page waits for ever.
  useEffect(
    () => () => {
      for (const waiting of queue.current.splice(0))
        waiting.answer({ allow: false });
    },
    [],
  );

  return {
    askConsent,
    dialog: <PageConsentDialog onAnswer={onAnswer} request={current} />,
  };
}
