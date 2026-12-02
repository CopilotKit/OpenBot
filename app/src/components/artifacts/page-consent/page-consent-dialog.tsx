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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { agentListQueryOptions } from "@/lib/agents/queries";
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
    name: "Use your apps",
    question: "Let this page use your apps?",
    gets: "It can use the apps one of your Bots uses, as you. Your organization's rules still apply, and anything that needs your approval is refused.",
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
 * the Bot that made the artifact first when they may use it.
 */
export function PageConsentDialog({
  request,
  onAnswer,
}: {
  /** What the page asks for, or null with nothing to ask. */
  request: ConsentInfo | null;
  onAnswer: (answer: ConsentAnswer) => void;
}) {
  const bots = useQuery({
    ...agentListQueryOptions(),
    enabled: request?.capability === "apps",
  });
  const [botId, setBotId] = useState<string | null>(null);
  const pickerId = useId();
  useEffect(() => {
    if (request?.capability !== "apps") return;
    const mine = bots.data ?? [];
    setBotId(
      mine.find((bot) => bot.id === request.defaultBotId)?.id ??
        mine[0]?.id ??
        null,
    );
  }, [request, bots.data]);

  const words = request ? CAPABILITY_WORDS[request.capability] : null;
  const apps = request?.capability === "apps";
  const items = (bots.data ?? []).map((bot) => ({
    value: bot.id,
    label: bot.name,
  }));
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
                  Use the apps of
                </label>
                {bots.isPending ? null : items.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    You have no Bots yet, so there are no apps to give it.
                  </p>
                ) : (
                  <Select
                    items={items}
                    onValueChange={(value) => {
                      if (typeof value === "string") setBotId(value);
                    }}
                    value={botId}
                  >
                    <SelectTrigger className="w-full" id={pickerId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(bots.data ?? []).map((bot) => (
                        <SelectItem key={bot.id} value={bot.id}>
                          <BotOrb
                            name={bot.name}
                            seed={bot.avatarSeed}
                            size={16}
                          />
                          {bot.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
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
