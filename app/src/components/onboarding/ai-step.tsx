import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  ChooseConnection,
  ChooserCard,
  ConnectedRow,
} from "@/components/settings/ai-connection-chooser";
import { Button } from "@/components/ui/button";
import { providerById } from "@/lib/ai-connection/providers";
import {
  type AiConnections,
  aiConnectionsQueryOptions,
  type PersonalAiConnection,
  personalAiConnectionQueryOptions,
} from "@/lib/ai-connection/queries";
import type { AiConnection } from "@/lib/api/generated/model";
import { AiWayOut } from "./ai-way-out";
import { StepIntro } from "./onboarding-frame";
import type { OnboardingStep } from "./onboarding-wizard";

/**
 * Onboarding's Connect your AI step, on an OpenBot that provides no AI of its own (OpenBot Cloud):
 * the person connects their own before they use OpenBot, with a key or an address, or by signing in
 * to a provider the server can sign them in to. Theirs alone: it follows them into every
 * organization they are in and is never shared with any of them.
 *
 * ONLY WHERE IT IS NEEDED, AND NO WAY PAST IT. The route puts the step in the list only when the
 * server says one is required and this person's runs have none (`needsAiConnection`); somebody whose
 * organization already has an AI never sees it, and adds their own later in Settings. Until the
 * server says a connection is in use, the step's button is disabled and there is no Not now.
 *
 * THE CHOOSER IS SETTINGS' OWN, ON THE PAGE. The same provider list, ways in and checks as
 * Settings → AI providers → Connect another AI (ai-connection-chooser.tsx), drawn in a card where the
 * other steps draw their picture: beside the words on a desktop, under them on a phone.
 *
 * SEVERAL, ONE AFTER ANOTHER. Each connection brings the person back to the list, where what they
 * connected has a check, so they can connect another or go on. One is enough to go on; the first is
 * the default (the server's rule), and which one is the default is changed in Settings.
 */
export function useAiStep(): OnboardingStep {
  const personal = useQuery(personalAiConnectionQueryOptions());
  const connected = personal.data ? personal.data.uses !== "none" : false;
  return {
    id: "ai",
    title: "Connect your AI",
    /*
     * The way out sits with the words on a desktop, beside the chooser, and under the chooser on a
     * phone, where the column reads top to bottom and connecting is what the step is for. Drawn in
     * one place or the other, never both: the hidden one is `display: none`, out of reach.
     */
    intro: () => (
      <StepIntro
        after={
          <div className="max-lg:hidden">
            <AiWayOut />
          </div>
        }
      >
        <p>
          Bots need an AI model to work. Connect one or more by signing in or
          with an API key. They're personal to you and never shared with your
          organization.
        </p>
        <p>You can add more or change them anytime in Settings.</p>
      </StepIntro>
    ),
    demo: () =>
      personal.data ? (
        <div className="flex flex-col gap-8">
          <AiChooserPane personal={personal.data} />
          {/*
           * No room of its own below: the frame keeps the fade's height above the phone's pinned
           * buttons for every step, so scrolled to the end Sign out stops just above the fade, as
           * Welcome's and the terms step's last lines do.
           */}
          <div className="lg:hidden">
            <AiWayOut />
          </div>
        </div>
      ) : null,
    primaryDisabled: !connected,
  };
}

/**
 * The person's own connections, as a list to add to. A server older than several connections (404),
 * or one where a person can't have their own (409), answers no list: the one connection's chooser,
 * as before.
 */
function AiChooserPane({ personal }: { personal: PersonalAiConnection }) {
  const list = useQuery(aiConnectionsQueryOptions("personal"));
  if (list.isPending) return null;
  // Keep an open form mounted if refreshing its cached list fails.
  if (list.isLoadingError)
    return (
      <div className="mx-auto w-full max-w-lg">
        <ChooserCard>
          <div className="flex flex-col gap-4">
            <p className="text-destructive text-sm" role="alert">
              Couldn't load your AI connections. Try again.
            </p>
            <div className="flex justify-end">
              <Button
                disabled={list.isFetching}
                onClick={() => void list.refetch()}
                size="sm"
                type="button"
                variant="outline"
              >
                Try again
              </Button>
            </div>
          </div>
        </ChooserCard>
      </div>
    );
  return list.data ? (
    <SeveralPane list={list.data} />
  ) : (
    <OnePane personal={personal} />
  );
}

/**
 * The provider list, with a check on each one connected. Connecting goes back to the list: the
 * chooser is drawn again from the list the connection refreshed (its mutation waits for that), and
 * a line only a screen reader hears says what was connected, since the form it was in is gone.
 */
function SeveralPane({ list }: { list: AiConnections }) {
  const [lastConnected, setLastConnected] = useState<{
    provider: AiConnection["provider"];
    round: number;
  }>();
  const name = lastConnected
    ? (providerById(lastConnected.provider)?.name ?? "Your AI")
    : null;
  return (
    <div className="mx-auto w-full max-w-lg">
      <ChooserCard>
        <ChooseConnection
          key={lastConnected?.round ?? 0}
          initialFocusProvider={lastConnected?.provider ?? undefined}
          mode={{
            kind: "adding",
            scope: "personal",
            signIns: list.signIns,
            connected: list.connections,
          }}
          onConnected={({ connection }) =>
            setLastConnected((previous) => ({
              provider: connection.provider,
              round: (previous?.round ?? 0) + 1,
            }))
          }
        />
      </ChooserCard>
      <p aria-live="polite" className="sr-only" role="status">
        {name ? `${name} is connected.` : ""}
      </p>
    </div>
  );
}

/** The one connection's chooser, or once connected, what is connected and a way to change it. */
function OnePane({ personal }: { personal: PersonalAiConnection }) {
  const [changing, setChanging] = useState(false);
  const connected = personal.uses !== "none";
  return (
    <div className="mx-auto w-full max-w-lg">
      <ChooserCard>
        {connected && !changing ? (
          <div className="flex flex-col gap-4">
            {personal.uses === "personal" ? (
              <ConnectedRow connection={personal.connection} />
            ) : (
              <p className="text-sm">
                Bots use the AI your organization set up.
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              Bots use it when they work for you.
            </p>
            <div className="flex justify-end">
              <Button
                onClick={() => setChanging(true)}
                size="sm"
                type="button"
                variant="ghost"
              >
                Change
              </Button>
            </div>
          </div>
        ) : (
          <ChooseConnection
            connection={personal.connection}
            mode={{ kind: "personal", signIns: personal.signIns }}
            onBack={connected ? () => setChanging(false) : undefined}
            onConnected={() => setChanging(false)}
          />
        )}
      </ChooserCard>
    </div>
  );
}
