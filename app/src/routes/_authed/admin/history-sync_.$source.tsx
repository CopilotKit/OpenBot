import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import {
  PageCard,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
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
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { ImportSyncCounts } from "@/lib/api/generated/model";
import {
  countsSentence,
  countText,
  HISTORY_SYNC_TITLE,
  SOURCE_WORDS,
  type SourceWords,
  scheduleSentence,
  WHO_SEES_WHAT,
  WORKSPACE_ID,
} from "@/lib/import-sync/format";
import {
  connectHistorySyncMutationOptions,
  disconnectHistorySyncMutationOptions,
  pauseHistorySyncMutationOptions,
  resumeHistorySyncMutationOptions,
  runHistorySyncMutationOptions,
} from "@/lib/import-sync/mutations";
import {
  type HistorySync,
  type HistorySyncSource,
  historySyncQueryOptions,
  isHistorySyncSource,
} from "@/lib/import-sync/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useOnePress } from "@/lib/one-press";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/history-sync_/$source")({
  beforeLoad: ({ params }) => {
    if (!isHistorySyncSource(params.source))
      throw redirect({ to: "/admin/history-sync", replace: true });
  },
  component: function SourceRoute() {
    const { source } = Route.useParams();
    return <HistorySyncSourcePage source={source as HistorySyncSource} />;
  },
});

const BACK = {
  label: HISTORY_SYNC_TITLE,
  linkProps: { to: "/admin/history-sync" },
} as const;

/**
 * Admin, Enterprise history, one source. Not connected, it asks for the key (and, for ChatGPT, the
 * workspace ID), which the server checks with the vendor before keeping. Connected, it says where
 * the sync stands, what the last one brought or why it failed, and offers Sync now, a switch to
 * pause it, a new key and Disconnect. The key is never shown again: only its last four characters.
 */
export function HistorySyncSourcePage({
  source,
}: {
  source: HistorySyncSource;
}) {
  const words = SOURCE_WORDS[source];
  const sync = useQuery(historySyncQueryOptions(source));
  const run = useMutation(runHistorySyncMutationOptions(queryClient));
  const runOnce = useOnePress();
  const media = (
    <HarnessMark className="size-7" id={words.mark} name={words.name} />
  );

  if (sync.isPending)
    return (
      <PageShell backButton={BACK} media={media} title={words.name}>
        {null}
      </PageShell>
    );
  if (sync.error)
    return (
      <PageShell
        backButton={BACK}
        description={words.brings}
        media={media}
        title={words.name}
      >
        <Notice>
          {loadFailure(
            sync.error,
            "Couldn't load this sync. Try again in a moment.",
          )}
        </Notice>
      </PageShell>
    );
  if (!sync.data)
    return (
      <PageShell
        backButton={BACK}
        description={words.brings}
        media={media}
        title={words.name}
      >
        <PageSection description={WHO_SEES_WHAT} title="Connect">
          <KeyForm source={source} submitLabel="Connect" words={words} />
        </PageSection>
      </PageShell>
    );

  const current = sync.data;
  const paused = current.state === "paused";
  return (
    <PageShell
      action={
        <Button
          disabled={paused || current.running || run.isPending}
          onClick={() =>
            runOnce.press((done) =>
              run.mutate(
                {
                  source,
                  // Sync now pressed again on the sync as it is shown here is the same press.
                  key: runOnce.keyFor(
                    `${current.lastSync?.finishedAt ?? ""}\u001f${current.nextSyncAt ?? ""}`,
                  ),
                },
                { onSettled: done },
              ),
            )
          }
        >
          {current.running ? "Syncing…" : "Sync now"}
        </Button>
      }
      backButton={BACK}
      description={words.brings}
      media={media}
      title={words.name}
    >
      {run.error ? <Notice>{failureSaid(run.error)}</Notice> : null}
      {current.lastSync && current.lastSync.outcome !== "succeeded" ? (
        <Notice>
          {current.lastSync.error ??
            "The last sync stopped. The next one starts from the same place."}
        </Notice>
      ) : null}
      <Status source={source} sync={current} words={words} />
      {current.lastSync ? <LastSync counts={current.lastSync.counts} /> : null}
      <PageSection
        description="Use a new key when the old one is rotated or revoked. OpenBot checks it before saving."
        title="Replace the key"
      >
        <KeyForm
          defaultWorkspace={current.workspaceId ?? ""}
          source={source}
          submitLabel="Replace key"
          words={words}
        />
      </PageSection>
      <Disconnect source={source} words={words} />
    </PageShell>
  );
}

/** Something went wrong, in the server's own sentence. */
function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-destructive text-sm" role="alert">
      {children}
    </p>
  );
}

function Status({
  source,
  sync,
  words,
}: {
  source: HistorySyncSource;
  sync: HistorySync;
  words: SourceWords;
}) {
  const pause = useMutation(pauseHistorySyncMutationOptions(queryClient));
  const resume = useMutation(resumeHistorySyncMutationOptions(queryClient));
  const switchOnce = useOnePress();
  const paused = sync.state === "paused";
  // The switch flipped again from the state it shows is the same press.
  const shown = `${sync.state}\u001f${sync.nextSyncAt ?? ""}\u001f${sync.lastSync?.finishedAt ?? ""}`;
  const failure = pause.error ?? resume.error;
  const rows: {
    title: string;
    value: string;
    mono?: boolean;
    description?: string;
  }[] = [
    {
      title: "Last sync",
      value: sync.running
        ? "Syncing now"
        : sync.lastSync
          ? relativeTime(sync.lastSync.finishedAt)
          : "Not yet",
      description:
        sync.lastSync?.outcome === "succeeded"
          ? countsSentence(sync.lastSync.counts)
          : sync.lastSync
            ? "Failed"
            : undefined,
    },
    {
      title: "Key",
      value: sync.keyHint,
      mono: true,
      description: `Connected ${relativeTime(sync.connectedAt)}.`,
    },
    ...(words.workspace && sync.workspaceId
      ? [{ title: words.workspace.label, value: sync.workspaceId, mono: true }]
      : []),
  ];
  return (
    <>
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Sync every hour</ItemTitle>
            <ItemDescription>{scheduleSentence(sync)}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Sync every hour"
              checked={!paused}
              disabled={pause.isPending || resume.isPending}
              onCheckedChange={(checked) =>
                switchOnce.press((done) => {
                  const press = {
                    source,
                    key: switchOnce.keyFor(`${checked}\u001f${shown}`),
                  };
                  if (checked) resume.mutate(press, { onSettled: done });
                  else pause.mutate(press, { onSettled: done });
                })
              }
            />
          </ItemActions>
        </Item>
        {rows.map((row) => (
          <Fragment key={row.title}>
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{row.title}</ItemTitle>
                {row.description ? (
                  <ItemDescription>{row.description}</ItemDescription>
                ) : null}
              </ItemContent>
              <ItemActions>
                <span
                  className={
                    row.mono
                      ? "font-mono text-muted-foreground text-xs"
                      : "text-muted-foreground text-sm"
                  }
                >
                  {row.value}
                </span>
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </PageRows>
      {failure ? <Notice>{failureSaid(failure)}</Notice> : null}
    </>
  );
}

/** What the last sync did, one count to a row. */
function LastSync({ counts }: { counts: ImportSyncCounts }) {
  const rows: { title: string; value: number; description?: string }[] = [
    { title: "People", value: counts.people },
    {
      title: "Members without an OpenBot account",
      value: counts.peopleSkipped,
      description:
        "Nothing of theirs comes in until they join with the same verified email.",
    },
    { title: "New conversations", value: counts.conversationsAdded },
    { title: "Updated conversations", value: counts.conversationsUpdated },
    ...(counts.botsAdded + counts.botsUpdated > 0
      ? [
          {
            title: "Projects brought in as Bots",
            value: counts.botsAdded + counts.botsUpdated,
          },
        ]
      : []),
  ];
  return (
    <PageSection title="Brought in by the last sync">
      <PageRows>
        {rows.map((row, index) => (
          <Fragment key={row.title}>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{row.title}</ItemTitle>
                {row.description ? (
                  <ItemDescription className="line-clamp-none">
                    {row.description}
                  </ItemDescription>
                ) : null}
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm tabular-nums">
                  {countText(row.value)}
                </span>
              </ItemActions>
            </Item>
            {index !== rows.length - 1 && <Separator />}
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}

/**
 * Not a sign-in, for password managers. Chrome ignores `autocomplete="off"` on a password field
 * (since 2014) and filled a saved password into the key, so the key field says `new-password`,
 * which browsers don't fill a saved password into (MDN, "Turning off form autocompletion"); and
 * the attribute each password manager documents for a field it should leave alone: 1Password
 * `data-1p-ignore`, LastPass `data-lpignore`, Bitwarden `data-bwignore`, Dashlane
 * `data-form-type="other"`.
 */
const NOT_A_SIGN_IN = {
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
} as const;

/**
 * The key, and for ChatGPT the workspace ID: to connect, or to replace a key that was rotated.
 * The key field is a password field that a password manager isn't asked to fill, and it is
 * emptied once the server has it. Only the button sends it (or Enter in a field, which presses
 * the button): typing, pasting or a browser filling the fields sends nothing.
 */
function KeyForm({
  source,
  words,
  submitLabel,
  defaultWorkspace = "",
}: {
  source: HistorySyncSource;
  words: SourceWords;
  submitLabel: string;
  defaultWorkspace?: string;
}) {
  const connect = useMutation(connectHistorySyncMutationOptions(queryClient));
  const connectOnce = useOnePress();
  const [apiKey, setApiKey] = useState("");
  const [workspaceId, setWorkspaceId] = useState(defaultWorkspace);
  const [tried, setTried] = useState(false);
  const keyMissing = apiKey.trim() === "";
  const workspaceWrong =
    words.workspace !== undefined && !WORKSPACE_ID.test(workspaceId.trim());
  const keyId = `${source}-key`;
  const workspaceFieldId = `${source}-workspace`;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (keyMissing || workspaceWrong) return;
        const input = {
          apiKey: apiKey.trim(),
          ...(words.workspace ? { workspaceId: workspaceId.trim() } : {}),
        };
        connectOnce.press((done) =>
          connect.mutate(
            {
              source,
              input,
              // The same key and workspace sent again is the same connect.
              key: connectOnce.keyFor(
                `${input.apiKey}\u001f${input.workspaceId ?? ""}`,
              ),
            },
            {
              onSuccess: () => {
                setApiKey("");
                setTried(false);
              },
              onSettled: done,
            },
          ),
        );
      }}
    >
      <PageCard
        className="mt-4"
        footer={
          <Button disabled={connect.isPending} type="submit">
            {connect.isPending ? "Checking the key…" : submitLabel}
          </Button>
        }
      >
        <FieldGroup>
          <Field data-invalid={tried && keyMissing}>
            <FieldLabel htmlFor={keyId}>{words.keyLabel}</FieldLabel>
            <FieldDescription>{words.keyHelp}</FieldDescription>
            <Input
              {...NOT_A_SIGN_IN}
              aria-invalid={tried && keyMissing}
              autoComplete="new-password"
              id={keyId}
              name="apiKey"
              onChange={(event) => setApiKey(event.target.value)}
              spellCheck={false}
              type="password"
              value={apiKey}
            />
            {tried && keyMissing ? (
              <FieldError errors={[{ message: "Paste the key." }]} />
            ) : null}
          </Field>
          {words.workspace ? (
            <Field data-invalid={tried && workspaceWrong}>
              <FieldLabel htmlFor={workspaceFieldId}>
                {words.workspace.label}
              </FieldLabel>
              <FieldDescription>{words.workspace.help}</FieldDescription>
              <Input
                {...NOT_A_SIGN_IN}
                aria-invalid={tried && workspaceWrong}
                autoComplete="off"
                id={workspaceFieldId}
                name="workspaceId"
                onChange={(event) => setWorkspaceId(event.target.value)}
                value={workspaceId}
              />
              {tried && workspaceWrong ? (
                <FieldError
                  errors={[
                    {
                      message:
                        "Use the ID as the admin console shows it: letters, numbers, - and _.",
                    },
                  ]}
                />
              ) : null}
            </Field>
          ) : null}
        </FieldGroup>
        {connect.error ? (
          <p className="mt-5 text-destructive text-sm" role="alert">
            {failureSaid(connect.error)}
          </p>
        ) : null}
      </PageCard>
    </form>
  );
}

function Disconnect({
  source,
  words,
}: {
  source: HistorySyncSource;
  words: SourceWords;
}) {
  const navigate = useNavigate();
  const disconnect = useMutation(
    disconnectHistorySyncMutationOptions(queryClient),
  );
  // Disconnect deletes the key, so it is confirmed first, as Managed updates confirms its own.
  const [confirming, setConfirming] = useState(false);
  const disconnectOnce = useOnePress();
  return (
    <PageSection
      action={
        <Button
          disabled={disconnect.isPending}
          onClick={() => setConfirming(true)}
          size="sm"
          variant="destructive"
        >
          {disconnect.isPending ? "Disconnecting…" : "Disconnect"}
        </Button>
      }
      description={`OpenBot stops syncing ${words.name} and deletes the key. Conversations already brought in stay with their people.`}
      title="Disconnect"
    >
      {disconnect.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(disconnect.error)}
        </p>
      ) : null}
      <Dialog
        onOpenChange={(open) => (open ? undefined : setConfirming(false))}
        open={confirming}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect {words.name}?</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4">
            <DialogDescription>
              OpenBot stops syncing and deletes the key. Conversations already
              brought in stay with their people. To sync again, connect with a
              key.
            </DialogDescription>
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setConfirming(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              Keep syncing
            </Button>
            <Button
              onClick={() => {
                setConfirming(false);
                disconnectOnce.press((done) =>
                  disconnect.mutate(
                    { source, key: disconnectOnce.keyFor(source) },
                    {
                      onSuccess: () => navigate({ to: "/admin/history-sync" }),
                      onSettled: done,
                    },
                  ),
                );
              }}
              size="sm"
              type="button"
              variant="destructive"
            >
              Disconnect
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}
