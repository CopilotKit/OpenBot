import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, useReducedMotionConfig } from "motion/react";
import * as React from "react";
import {
  type Icon,
  IconBolt,
  IconCheck,
  IconHistory,
  IconRepeat,
} from "@/components/icons";
import { useConnectInNewTab } from "@/components/plugins/connect-in-new-tab";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import { Item } from "@/components/ui/item";
import { addCuratedServerMutationOptions } from "@/lib/apps/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  deploymentCapabilitiesQueryOptions,
  offersMemory,
} from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import {
  appsSentence,
  type OnboardingApp,
  onboardingAppsQueryOptions,
} from "@/lib/onboarding/apps";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";
import { brandMark } from "./brand-marks";
import {
  Part,
  Reveal,
  SETTLE_EASE,
  Stage,
  usePlaying,
  useSequence,
} from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

/** How often a card that sent someone to a sign-in asks whether it is connected yet. */
const CHECK_EVERY_MS = 2000;

/** A small colored tile with a white glyph, set in a line like a word. */
function WordIcon({ icon: Glyph, tone }: { icon: Icon; tone: string }) {
  return (
    <span
      className={cn(
        "inline-flex size-6 items-center justify-center rounded-md align-middle text-white",
        tone,
      )}
    >
      <Glyph className="size-4" stroke={2} />
    </span>
  );
}

const ICONS = {
  routines: <WordIcon icon={IconRepeat} tone="bg-chart-1" />,
  memory: <WordIcon icon={IconHistory} tone="bg-chart-5" />,
  proactive: <WordIcon icon={IconBolt} tone="bg-chart-2" />,
};

/**
 * Your apps. What this OpenBot's Bots do, "Bots work better with your apps", then up to ten apps
 * to connect, in two columns (one on a phone), coming in one after another, then Continue.
 *
 * A card connects the way the chat's Connect card does (`useConnectInNewTab`): the sign-in opens in
 * a new tab, this one stays on the step, and the card says Connected once the server lists it. An
 * app from the catalogue that isn't added yet is added on the same press, first. Continue is always
 * there: apps are optional.
 */
export function AppsStep({ next }: StepProps) {
  const me = useQuery(currentUserQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const mine = useQuery(myCapabilitiesQueryOptions());
  const role = me.data?.role;
  const canAdd =
    deployment.data?.edition === "personal" ||
    (role !== undefined && role !== "member");
  const apps = useQuery(onboardingAppsQueryOptions(canAdd));
  const { shown, next: then } = useSequence(4);

  const sentence = appsSentence({
    memory: offersMemory(deployment.data),
    proactive: mine.data?.capabilities.proactive === true,
  });

  return (
    <Stage>
      <div className="flex flex-col gap-6">
        <TextEffect
          as="h1"
          className="text-xl font-medium"
          icons={ICONS}
          // The prototype's pause: the sentence settles, and 0.4s later the next line comes.
          onDone={() => setTimeout(then, SENTENCE_PAUSE_MS)}
          text={sentence}
        />
        <Part shown={shown(1)}>
          <TextEffect
            as="h2"
            className="text-xl"
            onStarted={then}
            text="Bots work better with your apps"
          />
        </Part>
        {apps.data ? (
          <Part shown={shown(2)}>
            <AppGrid apps={apps.data} onShown={then} />
          </Part>
        ) : null}
        <Part shown={shown(3)}>
          <Reveal className="self-end">
            <Button onClick={next}>Continue</Button>
          </Reveal>
        </Part>
      </div>
    </Stage>
  );
}

/** Each card's own lead-in, after the one before it. */
const CARD_STAGGER = 0.06;
/** From the first card's start to Continue's. */
const GRID_NEXT_MS = 1000;
const SENTENCE_PAUSE_MS = 400;

function AppGrid({
  apps,
  onShown,
}: {
  apps: readonly OnboardingApp[];
  onShown: () => void;
}) {
  const reduce = useReducedMotionConfig() ?? false;
  const playing = usePlaying();
  // Continue comes a second after the cards start, as the last ones settle.
  React.useEffect(() => {
    if (!playing) return;
    if (reduce) {
      onShown();
      return;
    }
    const timer = setTimeout(onShown, GRID_NEXT_MS);
    return () => clearTimeout(timer);
  }, [reduce, onShown, playing]);
  return (
    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-apps>
      {apps.map((app, index) => (
        <motion.li
          animate={playing ? { opacity: 1, y: 0 } : { opacity: 0, y: 8 }}
          initial={reduce ? false : { opacity: 0, y: 8 }}
          key={app.key}
          transition={
            reduce
              ? { duration: 0 }
              : {
                  opacity: {
                    duration: 0.5,
                    ease: "easeOut",
                    delay: index * CARD_STAGGER,
                  },
                  y: {
                    duration: 0.6,
                    ease: SETTLE_EASE,
                    delay: index * CARD_STAGGER,
                  },
                }
          }
        >
          <AppCard app={app} />
        </motion.li>
      ))}
    </ul>
  );
}

function AppCard({ app }: { app: OnboardingApp }) {
  const queryClient = useQueryClient();
  const connect = useConnectInNewTab();
  const add = useMutation(addCuratedServerMutationOptions(queryClient));
  // A catalogue entry gets its id once the press has added it.
  const [serverId, setServerId] = React.useState(app.serverId);
  const connections = useQuery({
    ...connectionsQueryOptions(),
    refetchInterval: connect.waiting ? CHECK_EVERY_MS : false,
  });
  const connected =
    serverId !== null &&
    (connections.data?.connections ?? []).some(
      (row) => row.serverId === serverId && row.revoked !== true,
    );
  const { waiting, stopWaiting } = connect;
  React.useEffect(() => {
    if (connected && waiting) stopWaiting();
  }, [connected, waiting, stopWaiting]);

  const press = () => {
    if (connected) return;
    if (serverId) {
      connect.open(serverId);
      return;
    }
    void connect.openAfter(() =>
      add.mutateAsync({ key: app.key }).then((added) => {
        setServerId(added.id);
        return added.id;
      }),
    );
  };

  const failure = add.error
    ? "Couldn't add that app. Try again."
    : connect.error?.message;
  const status = connected
    ? "Connected"
    : waiting
      ? "Finish in the other tab"
      : connect.pending || add.isPending
        ? "Opening…"
        : null;

  return (
    <div className="flex flex-col gap-1.5">
      <Item
        className={cn("bg-card text-left", connected && "border-primary")}
        size="sm"
        render={
          <button
            disabled={connect.pending || add.isPending}
            onClick={press}
            type="button"
          />
        }
        variant="outline"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted">
          <PluginLogo logo={brandMark(app) ?? app.logo} name={app.title} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" data-app>
            {app.title}
          </span>
          {status ? (
            <span className="block text-muted-foreground text-sm">
              {status}
            </span>
          ) : null}
        </span>
        {connected ? (
          <IconCheck aria-hidden className="size-4 text-primary" />
        ) : status ? null : (
          <span className="shrink-0 text-muted-foreground text-xs">
            Connect
          </span>
        )}
      </Item>
      {connect.blockedUrl && !connected ? (
        <a
          className="text-sm underline underline-offset-4"
          href={connect.blockedUrl}
          rel="noreferrer"
          target="_blank"
        >
          Open {app.title}'s sign-in
        </a>
      ) : null}
      {connect.needsKey ? (
        <p className="text-muted-foreground text-sm">
          {app.title} needs a key. Add it later in Connections.
        </p>
      ) : null}
      {failure ? <p className="text-destructive text-sm">{failure}</p> : null}
      {connect.consentStep}
    </div>
  );
}
