import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { IconPlus } from "@/components/icons";
import {
  ChooseConnection,
  ChooserCard,
  type ChooserMode,
  ConnectedRow,
} from "@/components/settings/ai-connection-chooser";
import { Button } from "@/components/ui/button";
import { isSignIn } from "@/lib/ai-connection/providers";
import {
  type AiConnections,
  aiConnectionQueryOptions,
  aiConnectionsQueryOptions,
  type ConnectionScope,
  desktopAiSupportQueryOptions,
  personalAiConnectionQueryOptions,
} from "@/lib/ai-connection/queries";
import type {
  AiConnection,
  AiConnectionEntry,
  AiConnectionLogin,
  AiConnectionProvider,
} from "@/lib/api/generated/model";
import { loadFailure } from "@/lib/load-failure";
import type { AiStepKind } from "@/lib/onboarding/steps";
import { reportAiStep } from "@/lib/onboarding/telemetry";
import { AiWayOut } from "./ai-way-out";
import { useSetup } from "./setup-context";
import { Stage } from "./stage";
import {
  StepActions,
  StepContinue,
  StepHeading,
  StepReveal,
} from "./step-content";
import type { StepProps } from "./step-props";

const PREVIEW_SIGN_INS: AiConnectionProvider[] = ["openai", "anthropic", "xai"];

type ScopedConnection = {
  scope: ConnectionScope;
  entry: AiConnection | AiConnectionEntry;
};

function connectedIn(
  scope: ConnectionScope,
  list: AiConnections | null | undefined,
  single: AiConnection | null | undefined,
): ScopedConnection[] {
  return (list?.connections ?? (single ? [single] : []))
    .filter((entry) => entry.provider !== null)
    .map((entry) => ({ scope, entry }));
}

export function AiOnboardingStep({
  next,
  back,
  kind,
  holdsBack,
  previewSignIn = false,
}: StepProps & {
  kind: AiStepKind;
  holdsBack: boolean;
  previewSignIn?: boolean;
}) {
  const setup = useSetup();
  const previewOnly = setup?.previewOnly === true || previewSignIn;
  const own = useQuery(personalAiConnectionQueryOptions()).data;
  const organization = useQuery({
    ...aiConnectionQueryOptions(),
    enabled: kind !== "personal",
  });
  const support = useQuery({
    ...desktopAiSupportQueryOptions(),
    enabled: kind === "desktop",
  });
  const simulated = setup?.simulatedEdition;
  const inDesktop =
    kind === "desktop" && (simulated?.inDesktop ?? support.data === "in-place");
  const canShare =
    kind === "organization" &&
    (simulated?.ai.personalAllowed ?? own?.available === true);
  const [selectedScope, setScope] = React.useState<ConnectionScope>();
  const scope =
    selectedScope ??
    (kind === "personal" || canShare ? "personal" : "organization");
  const organizationName = setup?.identity.organization;
  const sharedLabel = organizationName
    ? `Everyone at ${organizationName}`
    : "Everyone in the organization";
  const connects = kind === "desktop" ? "desktop" : scope;

  const mine = useQuery({
    ...aiConnectionsQueryOptions("personal"),
    enabled: !previewOnly && (kind === "personal" || canShare),
  });
  const shared = useQuery({
    ...aiConnectionsQueryOptions("organization"),
    enabled: !previewOnly && kind !== "personal",
  });
  const [adding, setAdding] = React.useState(false);
  const [selected, setSelected] = React.useState<AiConnectionProvider | null>(
    null,
  );
  const scopeFocus = React.useRef(false);
  const currentList = scope === "personal" ? mine : shared;
  const personalRows =
    kind === "personal" || canShare
      ? connectedIn("personal", mine.data, own?.connection)
      : [];
  const organizationRows =
    kind !== "personal"
      ? connectedIn("organization", shared.data, organization.data)
      : [];
  const rows = [...personalRows, ...organizationRows];
  const usable =
    !holdsBack &&
    (simulated
      ? simulated.ai.uses !== "none"
      : own?.uses === "personal" ||
        own?.uses === "organization" ||
        rows.some(({ entry }) => entry.ready));
  const summary = usable && !adding;
  const availableScopes: ConnectionScope[] = canShare
    ? ["personal", "organization"]
    : [scope];
  const canAdd = availableScopes.some(
    (candidate) => (candidate === "personal" ? mine : shared).data != null,
  );
  const listFailed =
    !previewOnly &&
    availableScopes.some(
      (candidate) => (candidate === "personal" ? mine : shared).isError,
    );

  const share = previewSignIn
    ? { signIns: PREVIEW_SIGN_INS, mine: null }
    : canShare && own
      ? {
          signIns: own.signIns,
          mine:
            own.connection.ready && isSignIn(own.connection.login)
              ? own.connection
              : null,
        }
      : undefined;
  let mode: ChooserMode;
  if (adding && currentList.data) {
    mode = {
      kind: "adding",
      scope,
      connected: currentList.data.connections,
      signIns: currentList.data.signIns,
      inDesktop,
    };
  } else if (scope === "personal") {
    mode = {
      kind: "personal",
      signIns: previewSignIn ? PREVIEW_SIGN_INS : (own?.signIns ?? []),
    };
  } else {
    mode = {
      kind: "organization",
      inDesktop,
      organizationWide: canShare,
      share,
    };
  }
  const showChooser = !summary && (!adding || currentList.data != null);
  const viewed = React.useRef(false);
  React.useEffect(() => {
    if (!showChooser || previewOnly || viewed.current) return;
    viewed.current = true;
    void reportAiStep({ action: "viewed", connects });
  }, [showChooser, previewOnly, connects]);

  function providerChosen(chosen: {
    provider: AiConnectionProvider;
    login: AiConnectionLogin | null;
  }) {
    if (!previewOnly)
      void reportAiStep({ action: "provider_clicked", connects, ...chosen });
  }

  function selectProvider(provider: AiConnectionProvider | null) {
    setSelected(provider);
    if (!provider && !adding) setScope(undefined);
  }

  function closeChooser() {
    setSelected(null);
    setScope(undefined);
    setAdding(false);
  }

  function changeScope(nextScope: ConnectionScope) {
    if (nextScope === scope) return;
    scopeFocus.current = true;
    setScope(nextScope);
  }

  function focusScopeButton(button: HTMLButtonElement | null) {
    if (button && scopeFocus.current) {
      scopeFocus.current = false;
      button.focus();
    }
  }

  function addMore() {
    if (currentList.data == null && canShare) {
      setScope(scope === "personal" ? "organization" : "personal");
    }
    setAdding(true);
  }

  return (
    <Stage>
      <div className="flex flex-col gap-5">
        <StepHeading
          key={summary ? "connected" : "chooser"}
          lead={
            summary
              ? "Connect another provider or continue with your setup."
              : "Pick the one you use most. You can add others later."
          }
          title={
            summary ? "Your AI is connected" : "Which AI do you already use?"
          }
        />
        {summary ? (
          <StepReveal className="flex flex-col gap-2" delay={0.1}>
            {rows.map(({ entry, scope: owner }) => (
              <div key={`${owner}:${entry.provider}`}>
                <ConnectedRow
                  connection={entry}
                  plain
                  ready={entry.ready}
                  owner={owner === "personal" ? "you" : "organization"}
                />
                <p className="px-3 py-1 text-sm text-muted-foreground">
                  {owner === "personal" ? "Just you" : sharedLabel}
                  {"isDefault" in entry &&
                  entry.isDefault &&
                  rows.filter((row) => row.scope === owner).length > 1
                    ? " · Default"
                    : ""}
                  {!entry.ready ? " · Needs attention" : ""}
                </p>
              </div>
            ))}
          </StepReveal>
        ) : showChooser ? (
          <StepReveal delay={0.14}>
            <div data-ai-scope={scope} data-ai-providers-open="">
              <ChooserCard>
                <ChooseConnection
                  connection={
                    adding
                      ? undefined
                      : scope === "personal"
                        ? own?.connection
                        : (organization.data ?? undefined)
                  }
                  initialProvider={selected ?? undefined}
                  key={scope}
                  list="onboarding"
                  mode={mode}
                  onConnected={closeChooser}
                  onProviderChosen={providerChosen}
                  onProviderSelectionChange={selectProvider}
                  onSelectConnected={adding ? closeChooser : undefined}
                  previewOnly={previewOnly}
                  scopeOptions={
                    canShare ? (
                      <>
                        <legend className="mb-2 text-sm font-medium">
                          Who can use this connection?
                        </legend>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            aria-pressed={scope === "personal"}
                            disabled={adding && mine.data == null}
                            onClick={() => changeScope("personal")}
                            ref={
                              scope === "personal"
                                ? focusScopeButton
                                : undefined
                            }
                            size="sm"
                            type="button"
                            variant={
                              scope === "personal" ? "secondary" : "outline"
                            }
                          >
                            Just me
                          </Button>
                          <Button
                            aria-pressed={scope === "organization"}
                            disabled={adding && shared.data == null}
                            onClick={() => changeScope("organization")}
                            ref={
                              scope === "organization"
                                ? focusScopeButton
                                : undefined
                            }
                            size="sm"
                            type="button"
                            variant={
                              scope === "organization" ? "secondary" : "outline"
                            }
                          >
                            {sharedLabel}
                          </Button>
                        </div>
                      </>
                    ) : undefined
                  }
                />
              </ChooserCard>
            </div>
          </StepReveal>
        ) : (
          <p className="text-sm text-muted-foreground">
            Adding more providers is unavailable for this connection.
          </p>
        )}
        {listFailed && (
          <div className="flex items-center gap-2" role="alert">
            <p className="text-sm text-destructive">
              {loadFailure(
                currentList.error ?? mine.error ?? shared.error,
                "Couldn't load your AI connections.",
              )}
            </p>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                if (mine.isError) void mine.refetch();
                if (shared.isError) void shared.refetch();
              }}
            >
              Try again
            </Button>
          </div>
        )}
        {!selected && (
          <StepActions>
            <StepContinue disabled={holdsBack} onClick={next}>
              {usable || holdsBack ? "Continue" : "Skip for now"}
            </StepContinue>
            {summary && canAdd && (
              <Button onClick={addMore} variant="ghost">
                <IconPlus aria-hidden />
                Add more
              </Button>
            )}
            {!summary && (adding || back) && (
              <Button onClick={adding ? closeChooser : back} variant="ghost">
                Back
              </Button>
            )}
          </StepActions>
        )}
        {!previewOnly && !usable && <AiWayOut />}
      </div>
    </Stage>
  );
}
