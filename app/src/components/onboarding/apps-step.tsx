import { CONNECTORS_PAGE } from "@openbot/shared/connectors-page";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { IconCheck, IconLoader, IconPlus } from "@/components/icons";
import { useConnectInNewTab } from "@/components/plugins/connect-in-new-tab";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Item } from "@/components/ui/item";
import { addDirectoryAppMutationOptions } from "@/lib/apps/mutations";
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
import { asValue, trackOnboarding } from "@/lib/onboarding/telemetry";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { brandMark } from "./brand-marks";
import { Stage } from "./stage";
import {
  StepActions,
  StepBack,
  StepContinue,
  StepHeading,
  StepReveal,
} from "./step-content";
import type { StepProps } from "./step-props";

/** How often a card that sent someone to a sign-in asks whether it is connected yet. */
const CHECK_EVERY_MS = 2000;

/**
 * Up to ten apps to connect. Use two columns when there are several choices and room for them.
 *
 * A card connects the way the chat's Connect card does (`useConnectInNewTab`): the sign-in opens in
 * a new tab, this one stays on the step, and the card says Connected once the server lists it. An
 * app that isn't added yet is added on the same press, first. Continue is always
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

  // How many apps the step offered, once they are in: onboarding's analytics.
  const listed = React.useRef(false);
  React.useEffect(() => {
    if (!apps.data || listed.current) return;
    listed.current = true;
    void trackOnboarding("apps", "listed", {
      count: Math.min(apps.data.length, 100),
    });
  }, [apps.data]);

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
              ? `Connect your account now or later on ${CONNECTORS_PAGE}.`
              : `Choose which accounts to connect so your Bots can use them. Connect more anytime on ${CONNECTORS_PAGE}.`
          }
          title="Connect your apps"
        />
        {apps.data ? (
          <ul
            className={
              apps.data.length > 1
                ? "grid grid-cols-1 gap-2 sm:grid-cols-2"
                : "grid gap-2"
            }
            data-apps
          >
            {apps.data.map((app, index) => (
              <li key={app.directoryEntryId ?? app.key}>
                <StepReveal delay={0.14 + Math.min(index, 5) * 0.045}>
                  <AppCard app={app} />
                </StepReveal>
              </li>
            ))}
          </ul>
        ) : null}
        <StepActions>
          <StepContinue onClick={next}>Continue</StepContinue>
          {back && <StepBack onClick={back} />}
        </StepActions>
        <StepReveal delay={0.28}>
          <p
            className="text-pretty text-sm text-muted-foreground"
            data-apps-description=""
          >
            {sentence}
          </p>
        </StepReveal>
      </div>
    </Stage>
  );
}

function AppCard({ app }: { app: OnboardingApp }) {
  const queryClient = useQueryClient();
  const connect = useConnectInNewTab();
  const add = useMutation(addDirectoryAppMutationOptions(queryClient));
  // The response supplies the id immediately, before the app list catches up.
  const [addedId, setAddedId] = React.useState<string | null>(null);
  const serverId = app.serverId ?? addedId;
  const connections = useQuery({
    ...connectionsQueryOptions(),
    refetchInterval: connect.waiting ? CHECK_EVERY_MS : false,
  });
  const connected = isActiveApp(serverId, connections.data?.connections ?? []);
  const { waiting, stopWaiting } = connect;
  React.useEffect(() => {
    if (connected && waiting) stopWaiting();
  }, [connected, waiting, stopWaiting]);

  /*
   * What happened to this app, for onboarding's analytics (lib/onboarding/telemetry.ts): pressed,
   * connected after a press, its sign-in tab blocked, or a failure, each once per card. The app is
   * named by its key (`gmail`), never by anything somebody typed: an app added by its address is
   * `custom` (`OnboardingApp.reportAs`).
   */
  const name = asValue(app.reportAs);
  const pressed = React.useRef(false);
  const told = React.useRef(new Set<string>());
  const once = (
    action: "app_connected" | "sign_in_blocked" | "failed",
    reason?: "add_failed" | "connect_failed" | "needs_key",
  ) => {
    const id = `${action}:${reason ?? ""}`;
    if (told.current.has(id)) return;
    told.current.add(id);
    void trackOnboarding("apps", action, { app: name, reason });
  };
  React.useEffect(() => {
    if (connected && pressed.current) once("app_connected");
  });
  React.useEffect(() => {
    if (connect.blockedUrl && !connected) once("sign_in_blocked");
  });
  React.useEffect(() => {
    if (add.error) once("failed", "add_failed");
    else if (connect.error) once("failed", "connect_failed");
    else if (connect.needsKey) once("failed", "needs_key");
  });

  const press = () => {
    if (connected) return;
    pressed.current = true;
    void trackOnboarding("apps", "app_pressed", {
      app: name,
      added: Boolean(serverId),
    });
    if (serverId) {
      connect.open(serverId);
      return;
    }
    const { directoryEntryId } = app;
    if (!directoryEntryId) return;
    void connect.openAfter(async () => {
      const id = await add.mutateAsync({ directoryEntryId });
      setAddedId(id);
      return id;
    });
  };

  const failure = add.error
    ? "Couldn't add that connector. Try again."
    : connect.error?.message;
  const opening = connect.pending || add.isPending;
  const status = connected
    ? "Connected"
    : waiting
      ? "Finish in the other tab"
      : opening
        ? "Opening…"
        : failure
          ? "Try again"
          : "Not connected";

  return (
    <div className="flex flex-col gap-1.5">
      <Item
        className="flex-nowrap text-left"
        size="xs"
        render={
          <button
            disabled={opening}
            aria-disabled={connected || undefined}
            onClick={press}
            type="button"
          />
        }
        variant="muted"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background">
          <PluginLogo
            appId={app.key}
            logo={brandMark(app) ?? app.logo}
            name={app.title}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" data-app>
            {app.title}
          </span>
          <span
            aria-live="polite"
            className="block truncate text-xs text-muted-foreground"
            title={status}
          >
            {status}
          </span>
        </span>
        {connected ? (
          <IconCheck aria-hidden className="size-4 shrink-0 text-success" />
        ) : opening || waiting ? (
          <IconLoader
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground motion-safe:animate-spin"
          />
        ) : (
          <IconPlus
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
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
          {/* Said, not linked: leaving setup halfway loses it. */}
          {app.title} needs a key. Add it later on {CONNECTORS_PAGE}.
        </p>
      ) : null}
      {failure ? <p className="text-destructive text-sm">{failure}</p> : null}
      {connect.consentStep}
    </div>
  );
}
