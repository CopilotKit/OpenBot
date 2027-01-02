import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ComponentProps, Fragment, useState } from "react";
import {
  CONNECT_YOUR_AI_PATH,
  NO_AI_CONNECTION,
} from "@/components/channels/add-model-key-link";
import {
  IconAlertTriangle,
  IconChevronRight,
  IconPlugOff,
  IconSparkles,
} from "@/components/icons";
import { WorkButton } from "@/components/licence/work-button";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  useCanConnectProviders,
  useConnectAiFix,
} from "@/lib/ai-connection/can-connect";
import { CHECKED_AGAIN } from "@/lib/ai-connection/checked-again";
import {
  type AiConnectionOwner,
  connectionName,
  describeConnection,
} from "@/lib/ai-connection/describe";
import {
  type Connected,
  checkAiConnectionMutationOptions,
  makeDefaultAiConnectionMutationOptions,
  removeAiConnectionMutationOptions,
} from "@/lib/ai-connection/mutations";
import {
  AI_PROVIDERS_TITLE,
  type JustConnected,
  useProviderPaths,
} from "@/lib/ai-connection/paths";
import {
  CHOOSE_ANOTHER_MODEL,
  needsAnotherModel,
  problemTitle,
} from "@/lib/ai-connection/problem-words";
import {
  AI_PROVIDERS,
  GOOGLE_SIGN_IN_ENDED,
  isSignIn,
  PERSONAL_PLAN,
  PROVIDER_RETIRED,
  personalPlan,
  providerById,
  providerRetired,
  signInRetired,
} from "@/lib/ai-connection/providers";
import {
  type AiConnectionEntry,
  type AiConnections,
  aiConnectionQueryOptions,
  aiConnectionsQueryOptions,
  type ConnectionScope,
  desktopAiSupportQueryOptions,
  needsAiConnection,
  type PersonalAiConnection,
  personalAiConnectionQueryOptions,
} from "@/lib/ai-connection/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { connectionImages, connectionImagesWords } from "@/lib/models/images";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { AiModelSection } from "./ai-connection";
import {
  ChooseConnection,
  ChooserCard,
  ConnectedRow,
} from "./ai-connection-chooser";
import { lastGoes } from "./ai-connection-list";
import { YourAiSection } from "./your-ai";

/**
 * Settings → AI providers and Admin → AI providers, as screens rather than dialogs
 * (`.claude/skills/openbot-screen-layout`, Screens, Not Dialogs):
 *
 * - The list: one row per connected provider, each a link to its page, and a row that connects
 *   another (ai-connection-list.tsx).
 * - A provider's page: how OpenBot signs in to it, Change (or Sign in again, Replace key), Make
 *   default, and Disconnect, which says beside its button what happens and, for the default with
 *   several left, asks which takes over.
 * - Connect another AI, and Change: the chooser Settings and onboarding share, on a card.
 *
 * Both places draw these same components; the links between them come from `useProviderPaths`.
 */

/** What every provider page reads: whose list, the list, and where it runs. */
function useProviders(scope: ConnectionScope) {
  const list = useQuery(aiConnectionsQueryOptions(scope));
  const support = useQuery(desktopAiSupportQueryOptions());
  const personal = useQuery(personalAiConnectionQueryOptions());
  // Each person brings their own AI here (OpenBot Cloud): the organization's is for everyone else.
  const organizationWide = personal.data?.available === true;
  const owner: AiConnectionOwner =
    scope === "organization" && organizationWide ? "organization" : "you";
  return {
    list,
    personal: personal.data,
    organizationWide,
    owner,
    // Inside an OpenBot Desktop that changes the organization's AI in place.
    inDesktop: support.data === "in-place",
    pending: list.isPending || support.isPending || personal.isPending,
  };
}

/** A provider's name before its connection is read, from the address. */
function nameFromAddress(id: string): string {
  return AI_PROVIDERS.find((provider) => provider.id === id)?.name ?? "AI";
}

const LIST_FAILED = "Couldn't load your AI connections. Try again in a moment.";

/**
 * Settings → AI providers: the person's own AI on OpenBot Cloud, and the organization's for whoever
 * may change it. The organization's alone everywhere else, where it is what every Bot runs on.
 */
export function ProvidersSettingsPage() {
  const connection = useQuery(aiConnectionQueryOptions());
  const personal = useQuery(personalAiConnectionQueryOptions());
  const cloud = personal.data?.available === true;
  // not a gate: it only holds back the "nothing here" line while the page's reads load.
  const settled = !connection.isPending && !personal.isPending;
  /*
   * Nothing to set here: a member of a team OpenBot, whose admin sets the AI, in a plain browser.
   * Inside OpenBot Desktop the section draws the row from before on its own.
   */
  const canConnect = useCanConnectProviders();
  const nothingHere = settled && !canConnect;
  // No AI at all (a company's own OpenBot whose configuration has no key): said so, never "set up".
  const noAi = personal.data?.uses === "none";
  const fix = useConnectAiFix(nothingHere && noAi);
  return (
    <PageShell
      description={
        cloud
          ? "Bots use your own AI when they work for you. Anyone who hasn't connected one uses your organization's."
          : "Connect the AI providers your Bots run on. Bots use the default unless someone picks a model from another provider in a conversation."
      }
      title={AI_PROVIDERS_TITLE}
    >
      {cloud ? <YourAiSection /> : null}
      {nothingHere && noAi ? (
        <PageEmpty
          action={
            fix ? (
              <a className={buttonVariants({ size: "sm" })} href={fix.href}>
                {fix.label}
              </a>
            ) : undefined
          }
          icon={IconPlugOff}
          title="No AI connected yet"
        >
          {NO_AI_CONNECTION}
        </PageEmpty>
      ) : nothingHere ? (
        <PageEmpty icon={IconSparkles} title="Set by your organization">
          Your Bots run on the AI your organization's admin set up.
        </PageEmpty>
      ) : (
        <AiModelSection alone={!cloud} organizationWide={cloud} />
      )}
    </PageShell>
  );
}

/** One provider's page: what it is, and the ways to change, promote and disconnect it. */
export function ProviderPage({
  id,
  scope,
  connected,
}: {
  id: string;
  scope: ConnectionScope;
  connected?: JustConnected;
}) {
  const paths = useProviderPaths();
  const providers = useProviders(scope);
  const back = { label: AI_PROVIDERS_TITLE, linkProps: paths.list() };
  const entry = providers.list.data?.connections.find(
    (connection) => connection.id === id,
  );
  /*
   * Just connected, the list may still be the one read before it: wait for it to be read again.
   * Coming from a switch of the one in use, too, until that read is in: the switch's answer names
   * no entry, so the one listed may still say it isn't the default.
   */
  if (
    providers.pending ||
    (providers.list.isFetching &&
      (!entry ||
        (connected === "in-use" && !providers.list.isFetchedAfterMount)))
  )
    return (
      <PageShell backButton={back} title={nameFromAddress(id)}>
        {null}
      </PageShell>
    );
  if (!providers.list.data)
    return (
      <PageShell backButton={back} title={nameFromAddress(id)}>
        <p className="text-destructive text-sm" role="alert">
          {LIST_FAILED}
        </p>
      </PageShell>
    );
  if (!entry)
    return (
      <PageShell backButton={back} title={nameFromAddress(id)}>
        <PageEmpty
          action={
            <Button
              render={(props) => <Link {...paths.connect(scope)} {...props} />}
              size="sm"
            >
              Connect an AI
            </Button>
          }
          icon={IconSparkles}
          title="Not connected"
        >
          {nameFromAddress(id)} isn't connected.
        </PageEmpty>
      </PageShell>
    );
  return (
    <ProviderDetails
      back={back}
      connected={connected}
      entry={entry}
      inDesktop={providers.inDesktop}
      list={providers.list.data}
      organizationWide={providers.organizationWide}
      owner={providers.owner}
      personal={providers.personal}
      scope={scope}
    />
  );
}

function ProviderDetails({
  back,
  connected,
  entry,
  inDesktop,
  list,
  organizationWide,
  owner,
  personal,
  scope,
}: {
  back: ComponentProps<typeof PageShell>["backButton"];
  connected?: JustConnected;
  entry: AiConnectionEntry;
  inDesktop: boolean;
  list: AiConnections;
  organizationWide: boolean;
  owner: AiConnectionOwner;
  personal: PersonalAiConnection | null | undefined;
  scope: ConnectionScope;
}) {
  const paths = useProviderPaths();
  const navigate = useNavigate();
  const desktop = inDesktop && scope === "organization";
  const makeDefault = useMutation(
    makeDefaultAiConnectionMutationOptions(queryClient, scope),
  );
  const remove = useMutation(
    removeAiConnectionMutationOptions(queryClient, scope),
  );
  const others = list.connections.filter(
    (other) => other.id !== entry.id && other.ready,
  );
  /*
   * The one connection a removal would leave, which the server then makes the default itself. With
   * more left, the person chooses which takes over, from those that can run.
   */
  const left = list.connections.filter((other) => other.id !== entry.id);
  const onlyOne = left.length === 1 ? left[0] : undefined;
  const choosing = entry.isDefault && !onlyOne && others.length > 0;
  // The default goes with others left, none of which can run: they stay, and none is the default.
  const noneCanTakeOver = entry.isDefault && left.length > 1 && !choosing;
  const [nextDefault, setNextDefault] = useState<string | null>(
    others[0]?.id ?? null,
  );
  // Inside OpenBot Desktop the default's plan engine runs beside it; the way off it is Change.
  const canDisconnect = !(desktop && entry.isDefault);
  // The organization's default changes in place (replaceAiConnection); any other connects again.
  const changesInPlace = scope === "organization" && entry.isDefault;
  const busy = makeDefault.isPending || remove.isPending;
  const name = connectionName(entry);
  const described = describeConnection(entry, owner);
  const retired = signInRetired(entry);
  // A provider OpenBot no longer offers: nothing changes it or makes it the default; it is removed.
  const gone = providerRetired(entry);
  /*
   * A plan inside OpenBot Desktop runs only while it is the default (its engine runs beside the
   * default alone), so the server lists one beside the default as not answering, and making it the
   * default is its fix: Make default starts its engine first.
   */
  const waitsForDefault =
    desktop && entry.login === "plan" && entry.problem?.code === "unreachable";
  const canMakeDefault = entry.ready || waitsForDefault;
  // The way to fix a connection that can't run, as the Change row names it.
  // A plan that runs only for the person who signed in: its fix is an API key, never signing in again.
  const onePersons = personalPlan(entry);
  const anotherModel = needsAnotherModel(entry.problem?.code);
  const fixLabel = retired
    ? GOOGLE_SIGN_IN_ENDED.action
    : onePersons
      ? PERSONAL_PLAN.connect
      : anotherModel
        ? CHOOSE_ANOTHER_MODEL
        : isSignIn(entry.login)
          ? "Sign in again"
          : "Replace key";
  // What disconnecting does, said beside the button and again in the dialog that asks first.
  const disconnectSays = !entry.isDefault
    ? "Its models are no longer offered in conversations. The default stays as it is."
    : onlyOne
      ? `Bots will use ${connectionName(onlyOne)} when nobody picked a model.`
      : choosing
        ? "It's the default AI. Choose which one Bots use when nobody picked a model."
        : noneCanTakeOver
          ? "It's the default AI, and none of the others can run now. Disconnect it and there's no default until you fix one and make it the default."
          : lastGoes(scope, organizationWide, personal);
  const [disconnecting, setDisconnecting] = useState(false);

  /**
   * After a removal, back to the list. A person whose runs now have no AI, where one is required, is
   * sent to connect one, as removing their own AI always did (the server's verdict, read again).
   */
  const afterRemoving = () => {
    void navigate(paths.list());
    if (scope !== "personal") return;
    void queryClient
      .fetchQuery({ ...personalAiConnectionQueryOptions(), staleTime: 0 })
      .then((after) => {
        if (needsAiConnection(after))
          window.location.assign(CONNECT_YOUR_AI_PATH);
      })
      .catch(() => {});
  };

  return (
    <PageShell
      backButton={back}
      description={
        gone
          ? "OpenBot keeps the key or sign-in and never shows it."
          : entry.isDefault
            ? "Bots use it when nobody picked a model. OpenBot keeps the key or sign-in and never shows it."
            : "Bots use it when someone picks one of its models. OpenBot keeps the key or sign-in and never shows it."
      }
      title={name}
    >
      {connected ? (
        <p className="text-muted-foreground text-sm" role="status">
          {connected === "added"
            ? "Connected. Pick one of its models in a conversation to use it. The default stays as it was."
            : owner === "organization"
              ? "Connected. Bots use it for anyone in your organization who hasn't connected their own AI."
              : "Connected. Your next message runs on it. Anything already running finishes on the connection it started with."}
        </p>
      ) : null}
      {retired ? (
        /*
         * A Google sign-in OpenBot no longer offers: what happened, and the one way on, which opens
         * Google Gemini's API key on this same connection.
         */
        <PageRows>
          <Item role="alert" size="sm">
            <ItemContent>
              <ItemTitle>{GOOGLE_SIGN_IN_ENDED.title}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {GOOGLE_SIGN_IN_ENDED.body}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                render={(props) => (
                  <Link {...paths.change(entry.id, scope)} {...props} />
                )}
                size="sm"
              >
                {GOOGLE_SIGN_IN_ENDED.action}
              </Button>
            </ItemActions>
          </Item>
        </PageRows>
      ) : gone ? (
        /*
         * A provider OpenBot no longer offers: the server's words, and the way on, connecting another
         * AI. The organization's default is changed in place to it, as Change does (inside OpenBot
         * Desktop that is the only way off the default); any other is connected beside it, and
         * Disconnect, below, removes this one.
         */
        <PageRows>
          <Item role="alert" size="sm">
            <ItemContent>
              <ItemTitle>{PROVIDER_RETIRED.title}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {entry.problem?.detail}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                render={(props) => (
                  <Link
                    {...(changesInPlace
                      ? paths.change(entry.id, scope)
                      : paths.connect(scope))}
                    {...props}
                  />
                )}
                size="sm"
              >
                {PROVIDER_RETIRED.connect}
              </Button>
            </ItemActions>
          </Item>
        </PageRows>
      ) : onePersons ? (
        /*
         * The organization's Claude or ChatGPT plan where several people use OpenBot: it runs only
         * for the person who signed in. The server's words, and the way on, an API key: in place for
         * the default, as Change does, or beside it for any other.
         */
        <PageRows>
          <Item role="alert" size="sm">
            <ItemContent>
              <ItemTitle>{PERSONAL_PLAN.title}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {entry.problem?.detail}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                render={(props) => (
                  <Link
                    {...(changesInPlace
                      ? paths.change(entry.id, scope)
                      : paths.connect(scope))}
                    {...props}
                  />
                )}
                size="sm"
              >
                {PERSONAL_PLAN.connect}
              </Button>
            </ItemActions>
          </Item>
        </PageRows>
      ) : (
        <StoppedConnection
          entry={entry}
          checks={!waitsForDefault}
          scope={scope}
        />
      )}
      <PageSection title="Connection">
        <PageRows>
          {(described?.details ?? []).map((detail, index) => (
            <Fragment key={detail.label}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{detail.label}</ItemTitle>
                </ItemContent>
                <ItemActions className="min-w-0">
                  <span className="text-end text-muted-foreground text-sm [overflow-wrap:anywhere]">
                    {detail.value}
                  </span>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
          {/* Whether it makes pictures: only of a connection that can run, since one that can't makes none. */}
          {entry.ready && !retired && !gone ? (
            <>
              {described?.details.length ? <Separator /> : null}
              <ImagesRow provider={entry.provider} />
            </>
          ) : null}
          {/*
           * A retired sign-in's way on is the notice's button above: it is the change, and so is a
           * plan that runs only for the person who signed in. A retired provider has no change at all.
           */}
          {retired || gone || onePersons ? null : (
            <>
              {described?.details.length || entry.ready ? <Separator /> : null}
              <Item
                render={<Link {...paths.change(entry.id, scope)} />}
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>{entry.ready ? "Change" : fixLabel}</ItemTitle>
                  <ItemDescription>
                    {changesInPlace
                      ? anotherModel
                        ? "Or switch provider, plan or key. Runs that start after that use it."
                        : "Switch to another provider, plan or key. Runs that start after that use it."
                      : anotherModel
                        ? "Change the model, or use another key."
                        : "Sign in again, or use another key."}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </>
          )}
        </PageRows>
      </PageSection>
      {entry.isDefault || gone ? null : (
        <PageSection title="Default">
          <PageRows>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Make it the default</ItemTitle>
                <ItemDescription>
                  {canMakeDefault
                    ? "Bots use the default when nobody picked a model."
                    : "Fix it before you make it the default."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                {canMakeDefault ? (
                  <Button
                    disabled={busy}
                    onClick={() => makeDefault.mutate({ entry, desktop })}
                    size="sm"
                    variant="outline"
                  >
                    {makeDefault.isPending
                      ? "Making it the default…"
                      : "Make default"}
                  </Button>
                ) : (
                  // Never a dead end: the fix itself, right where it is asked for.
                  <Button
                    render={(props) => (
                      <Link {...paths.change(entry.id, scope)} {...props} />
                    )}
                    size="sm"
                    variant="outline"
                  >
                    {fixLabel}
                  </Button>
                )}
              </ItemActions>
            </Item>
          </PageRows>
          {makeDefault.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {failureSaid(makeDefault.error)}
            </p>
          ) : null}
        </PageSection>
      )}
      {canDisconnect ? (
        <PageSection title="Disconnect">
          <PageRows>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Disconnect {name}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {disconnectSays}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  disabled={busy}
                  onClick={() => {
                    remove.reset();
                    setDisconnecting(true);
                  }}
                  size="sm"
                  variant="destructive"
                >
                  {remove.isPending ? "Disconnecting…" : "Disconnect"}
                </Button>
              </ItemActions>
              {choosing ? (
                <ItemFooter>
                  <fieldset className="m-0 flex w-full flex-col gap-2 border-0 p-0">
                    <legend className="mb-2 text-muted-foreground text-sm">
                      Bots will use
                    </legend>
                    {others.map((other) => (
                      <label
                        className="flex items-center gap-3 rounded-lg bg-muted px-3 py-2.5 text-sm"
                        key={other.id}
                      >
                        <input
                          checked={nextDefault === other.id}
                          className="size-4 shrink-0 accent-foreground"
                          name="next-default"
                          onChange={() => setNextDefault(other.id)}
                          type="radio"
                        />
                        {connectionName(other)}
                      </label>
                    ))}
                  </fieldset>
                </ItemFooter>
              ) : null}
            </Item>
          </PageRows>
          <ConfirmDialog
            action="Disconnect"
            error={remove.error}
            onConfirm={() =>
              /*
               * Awaited rather than mutate's own onSuccess: the list read again after the
               * removal no longer has this connection, so this page goes before the removal
               * settles, and a callback passed to mutate never runs once it has.
               */
              remove
                .mutateAsync({
                  id: entry.id,
                  nextDefault: choosing
                    ? others.find((other) => other.id === nextDefault)
                    : undefined,
                  desktop,
                })
                .then(() => {
                  setDisconnecting(false);
                  afterRemoving();
                })
                // Said in the dialog from remove.error.
                .catch(() => {})
            }
            onOpenChange={setDisconnecting}
            open={disconnecting}
            pending={remove.isPending}
            pendingAction="Disconnecting…"
            title={`Disconnect ${name}?`}
          >
            <p>{disconnectSays}</p>
          </ConfirmDialog>
          {!disconnecting && remove.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {failureSaid(remove.error)}
            </p>
          ) : null}
        </PageSection>
      ) : null}
    </PageShell>
  );
}

/**
 * Why this connection can't run: the title a conversation's card gives it, the server's sentence, and
 * Check again where a check can clear it (`CHECKED_AGAIN`). Once it works, it says so.
 */
function StoppedConnection({
  entry,
  checks,
  scope,
}: {
  entry: AiConnectionEntry;
  /** Off for a plan whose fix is making it the default: asking it again changes nothing. */
  checks: boolean;
  scope: ConnectionScope;
}) {
  const check = useMutation(checkAiConnectionMutationOptions(queryClient));
  if (entry.ready || !entry.problem)
    return check.data?.ready ? (
      <p className="text-muted-foreground text-sm" role="status">
        Working again. Your next message runs on it.
      </p>
    ) : null;
  return (
    <PageRows>
      <Item aria-busy={check.isPending || undefined} role="alert" size="sm">
        <ItemContent>
          <ItemTitle>{problemTitle(entry.problem.code)}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {entry.problem.detail}
          </ItemDescription>
          {check.isError ? (
            <p className="text-destructive text-sm">
              {failureSaid(check.error)}
            </p>
          ) : check.data && !check.isPending ? (
            <p className="text-muted-foreground text-xs">
              Checked again just now. Still not working.
            </p>
          ) : null}
        </ItemContent>
        {checks && CHECKED_AGAIN.has(entry.problem.code) ? (
          <ItemActions>
            <WorkButton
              disabled={check.isPending}
              onClick={() => check.mutate({ connectionId: entry.id, scope })}
              size="sm"
              variant="outline"
            >
              {check.isPending ? "Checking…" : "Check again"}
            </WorkButton>
          </ItemActions>
        ) : null}
      </Item>
    </PageRows>
  );
}

/**
 * Whether this connection makes pictures, read-only: the image model Bots use, or that it has none.
 * Nothing to set: OpenBot picks the model itself, and a person can ask for another by name.
 */
function ImagesRow({ provider }: { provider: string }) {
  const catalogue = useQuery(modelCatalogueQueryOptions());
  // While the catalogue is read the row holds its place with no value: nothing to say yet.
  const said = catalogue.data
    ? connectionImagesWords(connectionImages(catalogue.data, provider))
    : null;
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>Images</ItemTitle>
      </ItemContent>
      <ItemActions className="min-w-0">
        {catalogue.error ? (
          <span
            className="text-end text-pretty text-destructive text-sm"
            role="alert"
          >
            {loadFailure(
              catalogue.error,
              "Couldn't check. Try again in a moment.",
            )}
          </span>
        ) : (
          <span className="text-end text-muted-foreground text-sm [overflow-wrap:anywhere]">
            {said}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/**
 * Connect one more AI beside the others: the shared chooser, on its own page.
 *
 * Each connection goes back to the list, where what was connected has a check, as onboarding's
 * Connect your AI does: the person may connect another, or leave with Done. A provider's own page
 * is where a connection is changed, made the default or disconnected, not where adding one ends.
 * The chooser is drawn again from the list the connection refreshed (its mutation waits for that),
 * and a line only a screen reader hears says what was connected, since the form it was in is gone.
 */
export function ConnectProviderPage({ scope }: { scope: ConnectionScope }) {
  const paths = useProviderPaths();
  const navigate = useNavigate();
  const providers = useProviders(scope);
  const [lastConnected, setLastConnected] = useState<{
    provider: Connected["connection"]["provider"];
    round: number;
  }>();
  const connectedName = lastConnected
    ? (providerById(lastConnected.provider)?.name ?? "Your AI")
    : null;
  const back = { label: AI_PROVIDERS_TITLE, linkProps: paths.list() };
  const list = providers.list.data;
  const first = list?.connections.length === 0;
  const title = first
    ? scope === "personal"
      ? "Connect your AI"
      : "Connect an AI"
    : "Connect another AI";
  if (providers.pending)
    return (
      <PageShell backButton={back} title={title}>
        {null}
      </PageShell>
    );
  if (!list)
    return (
      <PageShell backButton={back} title={title}>
        <p className="text-destructive text-sm" role="alert">
          {LIST_FAILED}
        </p>
      </PageShell>
    );
  return (
    <PageShell
      backButton={back}
      description={
        first
          ? scope === "personal"
            ? "Choose the AI your Bots use when they work for you. It's yours alone."
            : "Choose the AI your Bots use. OpenBot checks the connection before it saves it."
          : "Choose another AI your Bots can use. The ones already connected keep working."
      }
      title={title}
    >
      <ChooserCard>
        <ChooseConnection
          connectedHere={lastConnected !== undefined}
          initialFocusProvider={lastConnected?.provider ?? undefined}
          key={lastConnected?.round ?? 0}
          mode={{
            kind: "adding",
            scope,
            signIns: list.signIns,
            connected: list.connections,
            owner: providers.owner,
            inDesktop: providers.inDesktop && scope === "organization",
          }}
          onBack={() => void navigate(paths.list())}
          onConnected={({ connection }) =>
            setLastConnected((previous) => ({
              provider: connection.provider,
              round: (previous?.round ?? 0) + 1,
            }))
          }
        />
      </ChooserCard>
      <p aria-live="polite" className="sr-only" role="status">
        {connectedName ? `${connectedName} is connected.` : ""}
      </p>
    </PageShell>
  );
}

/**
 * Change one connection. The organization's default changes in place, as it always did
 * (replaceAiConnection), which inside OpenBot Desktop is the one way to a plan Desktop holds. Any
 * other connects its own provider again, which replaces it: a stopped one is fixed this way.
 */
export function ChangeProviderPage({
  id,
  scope,
}: {
  id: string;
  scope: ConnectionScope;
}) {
  const paths = useProviderPaths();
  const navigate = useNavigate();
  const providers = useProviders(scope);
  const entry = providers.list.data?.connections.find(
    (connection) => connection.id === id,
  );
  const changesInPlace = scope === "organization" && entry?.isDefault === true;
  const current = useQuery({
    ...aiConnectionQueryOptions(),
    enabled: changesInPlace,
  });
  // Desktop's sentence when it couldn't finish after the switch: shown here, not lost on the way.
  const [done, setDone] = useState<Connected | null>(null);
  const back = {
    // A provider this app doesn't know has no name of its own: the connection's, as its page says.
    label:
      providerById(id) || !entry ? nameFromAddress(id) : connectionName(entry),
    linkProps: paths.provider(id, scope),
  };
  const name = entry ? connectionName(entry) : nameFromAddress(id);
  // A Google sign-in OpenBot no longer offers: this page takes its Gemini API key.
  const retired = signInRetired(entry);
  const title = !entry
    ? `Change ${name}`
    : retired
      ? GOOGLE_SIGN_IN_ENDED.action
      : personalPlan(entry)
        ? PERSONAL_PLAN.connect
        : changesInPlace
          ? providers.organizationWide
            ? "Change your organization's AI"
            : "Change AI connection"
          : entry.ready
            ? `Change ${name}`
            : `Reconnect ${name}`;
  if (done)
    return (
      <PageShell
        backButton={{ label: AI_PROVIDERS_TITLE, linkProps: paths.list() }}
        title={`Connected to ${describeConnection(done.connection)?.provider ?? "your AI"}`}
      >
        <ConnectedRow connection={done.connection} owner={providers.owner} />
        <p className="mt-3 text-destructive text-sm" role="alert">
          {done.desktopProblem}
        </p>
      </PageShell>
    );
  if (providers.pending || (changesInPlace && current.isPending))
    return (
      <PageShell backButton={back} title={title}>
        {null}
      </PageShell>
    );
  if (!providers.list.data || !entry)
    return (
      <PageShell backButton={back} title={title}>
        <p className="text-destructive text-sm" role="alert">
          {providers.list.data ? `${name} isn't connected.` : LIST_FAILED}
        </p>
      </PageShell>
    );
  const list = providers.list.data;
  // A provider OpenBot no longer offers can't be connected again: another AI goes beside it.
  if (providerRetired(entry) && !changesInPlace)
    return (
      <PageShell backButton={back} title={name}>
        <PageEmpty
          action={
            <Button
              render={(props) => <Link {...paths.connect(scope)} {...props} />}
              size="sm"
            >
              {PROVIDER_RETIRED.connect}
            </Button>
          }
          icon={IconAlertTriangle}
          title={PROVIDER_RETIRED.title}
        >
          {entry.problem?.detail}
        </PageEmpty>
      </PageShell>
    );
  return (
    <PageShell
      backButton={back}
      description={
        changesInPlace
          ? "OpenBot checks the connection before it switches. Nothing changes if the check fails."
          : "OpenBot checks the connection before it saves it. Nothing changes if the check fails."
      }
      title={title}
    >
      <ChooserCard>
        <ChooseConnection
          connection={changesInPlace ? (current.data ?? undefined) : undefined}
          mode={
            changesInPlace
              ? {
                  kind: "organization",
                  inDesktop: providers.inDesktop,
                  organizationWide: providers.organizationWide,
                  // Opened on the provider's API key, where its sign-in can't be kept.
                  ...(retired || personalPlan(entry)
                    ? { provider: entry.provider }
                    : {}),
                }
              : {
                  kind: "adding",
                  scope,
                  signIns: list.signIns,
                  connected: list.connections,
                  owner: providers.owner,
                  provider: entry.provider,
                  login: entry.login,
                  reconnecting: name,
                  inDesktop: providers.inDesktop && scope === "organization",
                }
          }
          onBack={() => void navigate(paths.provider(id, scope))}
          onConnected={(next) => {
            if (next.desktopProblem) {
              setDone(next);
              return;
            }
            void navigate(
              paths.provider(
                next.connection.provider ?? id,
                scope,
                next.isDefault === false ? "added" : "in-use",
              ),
            );
          }}
        />
      </ChooserCard>
    </PageShell>
  );
}
