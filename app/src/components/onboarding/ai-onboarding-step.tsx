import { WorkButton } from "@/components/licence/work-button";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as React from "react";
import { IconPlus } from "@/components/icons";
import {
  ChooseConnection,
  ChooserCard,
  type ChooserMode,
  ConnectedRow,
} from "@/components/settings/ai-connection-chooser";
import { Button } from "@/components/ui/button";
import { checkAiConnectionMutationOptions } from "@/lib/ai-connection/mutations";
import { isSignIn } from "@/lib/ai-connection/providers";
import {
  type AiConnections,
  aiConnectionQueryOptions,
  aiConnectionsQueryOptions,
  type ConnectionScope,
  desktopAiSupportQueryOptions,
  ownAiConnections,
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
import { reportAiStep, trackOnboarding } from "@/lib/onboarding/telemetry";
import { queryClient } from "@/query-client";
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

/** Why a connection can't run, as the server says it. Null for one that can, or that says nothing. */
function problemOf(entry: ScopedConnection["entry"]) {
  return "problem" in entry && !entry.ready ? entry.problem : null;
}

/** What is wrong with a connection, in the server's words, and Check again once it's fixed. */
function ConnectionProblem({
  entry,
  scope,
}: {
  entry: AiConnectionEntry;
  scope: ConnectionScope;
}) {
  const check = useMutation(checkAiConnectionMutationOptions(queryClient));
  return (
    <div className="flex flex-col items-start gap-2 px-3 pb-1">
      <p className="text-sm text-destructive" role="alert">
        {check.isError ? check.error.message : entry.problem?.detail}
      </p>
      <WorkButton
        disabled={check.isPending}
        onClick={() => check.mutate({ connectionId: entry.id, scope })}
        size="sm"
        variant="outline"
      >
        {check.isPending ? "Checking…" : "Check again"}
      </WorkButton>
    </div>
  );
}

export function AiOnboardingStep({
  next,
  back,
  kind,
  holdsBack,
}: StepProps & {
  kind: AiStepKind;
  holdsBack: boolean;
}) {
  const setup = useSetup();
  const own = useQuery(personalAiConnectionQueryOptions()).data;
  const organization = useQuery({
    ...aiConnectionQueryOptions(),
    enabled: kind !== "personal",
  });
  const support = useQuery({
    ...desktopAiSupportQueryOptions(),
    enabled: kind === "desktop",
  });
  const inDesktop = kind === "desktop" && support.data === "in-place";
  const canShare = kind === "organization" && own?.available === true;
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
    enabled: kind === "personal" || canShare,
  });
  const shared = useQuery({
    ...aiConnectionsQueryOptions("organization"),
    enabled: kind !== "personal",
  });
  const [adding, setAdding] = React.useState(false);
  // Replacing the connection where the server keeps one per scope and so offers no Add more.
  const [changing, setChanging] = React.useState(false);
  const [selected, setSelected] = React.useState<AiConnectionProvider | null>(
    null,
  );
  const scopeFocus = React.useRef(false);
  const currentList = scope === "personal" ? mine : shared;
  const personalRows =
    kind === "personal" || canShare
      ? ownAiConnections(own, mine.data).map((entry) => ({
          scope: "personal" as const,
          entry,
        }))
      : [];
  const organizationRows =
    kind !== "personal"
      ? connectedIn("organization", shared.data, organization.data)
      : [];
  const rows = [...personalRows, ...organizationRows];
  const usable =
    !holdsBack &&
    (own?.uses === "personal" ||
      own?.uses === "organization" ||
      rows.some(({ entry }) => entry.ready));
  /*
   * Connected, but the provider won't run anything: said here, not at the first task. Judged by the
   * connections this person's Bots use. Their own come first even while stopped: the server never
   * falls back to the organization's. With the organization's in use, that one runs.
   */
  const inUse =
    own?.uses === "personal"
      ? personalRows
      : own?.uses === "organization"
        ? []
        : rows;
  const troubled =
    inUse.some(({ entry }) => problemOf(entry)) &&
    !inUse.some(({ entry }) => entry.ready);
  const summary = (usable || troubled) && !adding && !changing;
  const availableScopes: ConnectionScope[] = canShare
    ? ["personal", "organization"]
    : [scope];
  const canAdd = availableScopes.some(
    (candidate) => (candidate === "personal" ? mine : shared).data != null,
  );
  const listFailed = availableScopes.some(
    (candidate) => (candidate === "personal" ? mine : shared).isError,
  );

  const share =
    canShare && own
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
      signIns: own?.signIns ?? [],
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
    if (!showChooser || viewed.current) return;
    viewed.current = true;
    void reportAiStep({ action: "viewed", connects });
  }, [showChooser, connects]);

  function providerChosen(chosen: {
    provider: AiConnectionProvider;
    login: AiConnectionLogin | null;
  }) {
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
    setChanging(false);
  }

  function changeScope(nextScope: ConnectionScope) {
    if (nextScope === scope) return;
    scopeFocus.current = true;
    setScope(nextScope);
    // Who the connection is for, chosen after the provider: what provider_clicked can't say.
    void trackOnboarding(
      "ai",
      "scope_chosen",
      { scope: nextScope },
      { provider: selected },
    );
  }

  function connectFailed(failure: {
    provider: AiConnectionProvider | null;
    login: AiConnectionLogin | null;
    reason:
      | "sign_in_failed"
      | "code_refused"
      | "wrong_page_pasted"
      | "connect_failed";
    status?: number;
  }) {
    void trackOnboarding(
      "ai",
      "connect_failed",
      { reason: failure.reason, status: failure.status },
      { connects, provider: failure.provider, login: failure.login },
    );
  }

  function focusScopeButton(button: HTMLButtonElement | null) {
    if (button && scopeFocus.current) {
      scopeFocus.current = false;
      button.focus();
    }
  }

  function addMore() {
    void trackOnboarding("ai", "add_more");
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
              ? troubled
                ? "Fix this connection or add another provider."
                : canAdd
                  ? "Continue with this setup or add another provider."
                  : "Your Bots can use this connection."
              : "Start with a provider you already use."
          }
          title={
            summary
              ? troubled
                ? "Your AI needs attention"
                : "Your AI is connected"
              : "Choose your AI"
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
                {"problem" in entry && problemOf(entry) ? (
                  <ConnectionProblem entry={entry} scope={owner} />
                ) : null}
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
                  onFailure={connectFailed}
                  onProviderChosen={providerChosen}
                  onProviderSelectionChange={selectProvider}
                  onSelectConnected={adding ? closeChooser : undefined}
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
            <StepContinue
              disabled={holdsBack}
              onClick={() => {
                // Skip for now: on without an AI.
                if (!usable && !holdsBack)
                  void trackOnboarding("ai", "skipped");
                next();
              }}
            >
              {usable || holdsBack ? "Continue" : "Skip for now"}
            </StepContinue>
            {summary && canAdd && (
              <Button onClick={addMore} variant="ghost">
                <IconPlus aria-hidden />
                Add more
              </Button>
            )}
            {summary && !canAdd && (
              <Button
                onClick={() => {
                  void trackOnboarding("ai", "change");
                  setChanging(true);
                }}
                variant="ghost"
              >
                Change
              </Button>
            )}
            {(adding || changing || back) && (
              <Button
                onClick={adding || changing ? closeChooser : back}
                variant="ghost"
              >
                Back
              </Button>
            )}
          </StepActions>
        )}
        {!usable && <AiWayOut />}
      </div>
    </Stage>
  );
}
