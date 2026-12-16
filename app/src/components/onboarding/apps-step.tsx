import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { isActiveApp } from "@/lib/onboarding/activity";
import {
  appsSentence,
  type OnboardingApp,
  onboardingAppsQueryOptions,
} from "@/lib/onboarding/apps";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";
import { brandMark } from "./brand-marks";
import { Stage } from "./stage";
import {
  StepActions,
  StepContinue,
  StepHeading,
  StepReveal,
} from "./step-content";
import type { StepProps } from "./step-props";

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
 * to connect, in two columns (one on a phone), followed by Continue.
 *
 * A card connects the way the chat's Connect card does (`useConnectInNewTab`): the sign-in opens in
 * a new tab, this one stays on the step, and the card says Connected once the server lists it. An
 * app from the catalogue that isn't added yet is added on the same press, first. Continue is always
 * there: apps are optional.
 */
export function AppsStep({ next, back }: StepProps) {
  const me = useQuery(currentUserQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const mine = useQuery(myCapabilitiesQueryOptions());
  const role = me.data?.role;
  const canAdd =
    deployment.data?.edition === "personal" ||
    (role !== undefined && role !== "member");
  const apps = useQuery(onboardingAppsQueryOptions(canAdd));

  const sentence = appsSentence({
    memory: offersMemory(deployment.data),
    proactive: mine.data?.capabilities.proactive === true,
  });

  return (
    <Stage>
      <div className="flex flex-col gap-6">
        <StepHeading
          lead={
            apps.data?.length === 1
              ? "Connect this app now, or find other available apps later in Connections."
              : "Bots work where you already do. Add a few now, or connect more anytime."
          }
          title="Connect your apps"
        />
        <StepReveal delay={0.1}>
          <p
            className="text-pretty text-muted-foreground"
            data-apps-description=""
          >
            <span className="sr-only">
              {sentence
                .replace(/\[\w+\]/g, "")
                .replace(/ +([,.])/g, "$1")
                .replace(/ {2,}/g, " ")}
            </span>
            <span aria-hidden>
              {sentence.split(/(\[\w+\])/).map((part) => {
                const key = part.slice(1, -1) as keyof typeof ICONS;
                return part.startsWith("[") && Object.hasOwn(ICONS, key) ? (
                  <React.Fragment key={key}>{ICONS[key]}</React.Fragment>
                ) : (
                  part
                );
              })}
            </span>
          </p>
        </StepReveal>
        {apps.data ? (
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-apps>
            {apps.data.map((app, index) => (
              <li key={app.key}>
                <StepReveal delay={0.14 + Math.min(index, 5) * 0.045}>
                  <AppCard app={app} />
                </StepReveal>
              </li>
            ))}
          </ul>
        ) : null}
        <StepActions>
          <StepContinue onClick={next}>Continue</StepContinue>
          {back && (
            <Button onClick={back} variant="ghost">
              Back
            </Button>
          )}
        </StepActions>
      </div>
    </Stage>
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
  const connected = isActiveApp(
    serverId ?? app.serverId,
    connections.data?.connections ?? [],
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
