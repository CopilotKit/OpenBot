import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import React, { useEffect, useRef } from "react";
import {
  IconAlertTriangle,
  IconApps,
  IconBook,
  IconBrain,
  IconCalendarRepeat,
  IconChevronRight,
  IconInfoCircle,
  IconMessages,
  IconNotes,
  IconRobot,
} from "@/components/icons";
import { importSource } from "@/components/imports/sources";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import type {
  AssistantImport,
  ImportedProject,
  ImportSummary,
} from "@/lib/api/generated/model";
import {
  importFinished,
  retryImportMutationOptions,
} from "@/lib/imports/mutations";
import { importQueryOptions, isRunning } from "@/lib/imports/queries";
import {
  countSaid,
  importDescription,
  importTitle,
  progressPercent,
  progressSaid,
  receivedPercent,
  SUMMARY_KINDS,
} from "@/lib/imports/words";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useOnePress } from "@/lib/one-press";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/settings/imports/$importId")({
  component: ImportPage,
});

const BACK = {
  label: "Import",
  linkProps: { to: "/settings/import" } as const,
};

/**
 * One import: how far it has got while it runs, and once done, what came in, what was updated,
 * what to connect again and anything that came in differently. It is asked again every few seconds
 * while it runs, so the page moves on by itself, and the conversations list is refreshed the moment
 * it finishes.
 */
function ImportPage() {
  const { importId } = Route.useParams();
  const query = useQuery(importQueryOptions(importId));
  const one = query.data;

  // The moment it finishes here, the conversations and apps it brought are read again.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (!one) return;
    if (isRunning(one)) wasRunning.current = true;
    else if (wasRunning.current) {
      wasRunning.current = false;
      void importFinished(queryClient);
    }
  }, [one]);

  if (query.isPending)
    return (
      <PageShell backButton={BACK} title="Import">
        {null}
      </PageShell>
    );
  if (query.error || !one)
    return (
      <PageShell backButton={BACK} title="Import">
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            query.error,
            "Couldn't load this import. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );

  return (
    <PageShell
      backButton={BACK}
      description={importDescription(one)}
      title={importTitle(one)}
    >
      {one.status === "imported" && one.summary ? (
        <Summary importId={one.id} summary={one.summary} />
      ) : one.status === "failed" ? (
        <Stopped one={one} />
      ) : one.status === "waiting-for-file" || one.status === "receiving" ? (
        <UploadStopped one={one} />
      ) : one.status === "ready" ? (
        <NotStarted one={one} />
      ) : (
        <Running one={one} />
      )}
    </PageShell>
  );
}

/** While the server brings it in: what it is on, and how far through the conversations. */
function Running({ one }: { one: AssistantImport }) {
  const percent = progressPercent(one);
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border p-4"
      data-slot="import-progress"
    >
      <Progress value={percent}>
        <ProgressLabel>{progressSaid(one)}</ProgressLabel>
        {percent === null ? null : <ProgressValue />}
      </Progress>
      <p className="text-muted-foreground text-sm text-pretty">
        You can leave this page. The import carries on by itself, and your
        conversations appear as they come in.
      </p>
    </div>
  );
}

function NotStarted({ one }: { one: AssistantImport }) {
  const start = useMutation(retryImportMutationOptions(queryClient));
  const once = useOnePress();
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border p-4"
      data-slot="import-not-started"
    >
      <p className="text-sm text-pretty">
        The whole file arrived, and the import hasn't started.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={start.isPending}
          onClick={() =>
            once.press((done) =>
              start.mutate(
                { importId: one.id, key: once.keyFor(one.id) },
                { onSettled: done },
              ),
            )
          }
          size="sm"
        >
          {start.isPending ? "Starting…" : "Start"}
        </Button>
        {start.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(start.error)}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** An upload that stopped before every part arrived: the same file again carries on. */
function UploadStopped({ one }: { one: AssistantImport }) {
  const source = one.source ? importSource(one.source) : undefined;
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <p className="text-sm text-pretty">
        The upload stopped at {receivedPercent(one)}%. Add the same file again
        to carry on from there.
      </p>
      {source ? (
        <div>
          <Button
            render={
              <Link
                params={{ source: source.id }}
                to="/settings/import/$source"
              />
            }
            size="sm"
            variant="outline"
          >
            Add the file again
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** An import that stopped: why, and Try again, which goes on from where it got to. */
function Stopped({ one }: { one: AssistantImport }) {
  const retry = useMutation(retryImportMutationOptions(queryClient));
  const once = useOnePress();
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <p className="flex items-start gap-2 text-sm text-pretty" role="alert">
        <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
        <span>{one.error ?? "The import stopped."}</span>
      </p>
      <p className="text-muted-foreground text-sm text-pretty">
        Try again to carry on from where it stopped. Nothing it brought in so
        far is made twice.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={retry.isPending}
          onClick={() =>
            once.press((done) =>
              retry.mutate(
                {
                  importId: one.id,
                  // Pressed again on this same stop, it is the same start.
                  key: once.keyFor(`${one.id}\u001f${one.error ?? ""}`),
                },
                { onSettled: done },
              ),
            )
          }
          size="sm"
        >
          {retry.isPending ? "Starting…" : "Try again"}
        </Button>
        {retry.error ? (
          <p className="text-destructive text-sm" role="alert">
            {loadFailure(retry.error, "Couldn't start it again. Try again.")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

const KIND_ICONS: Record<
  (typeof SUMMARY_KINDS)[number]["key"],
  React.ComponentType<{ className?: string }>
> = {
  conversations: IconMessages,
  bots: IconRobot,
  routines: IconCalendarRepeat,
  skills: IconBook,
  memories: IconBrain,
  apps: IconApps,
};

const KIND_TITLES: Record<(typeof SUMMARY_KINDS)[number]["key"], string> = {
  conversations: "Conversations",
  bots: "Bots",
  routines: "Routines",
  skills: "Skills",
  memories: "Memories",
  apps: "Connectors",
};

/** The note saying keys and tokens in the apps' settings stayed behind (the coding-tool syncs'). */
const KEYS_KEPT = "secret-dropped";

const INSTRUCTIONS_SAID: Record<string, string> = {
  added: "Added to your standing instructions.",
  unchanged: "Already in your standing instructions.",
};

/**
 * The projects that came over as Bots without their name and instructions (ChatGPT's export holds
 * neither), each opening the screen that brings them over with the project prompt.
 */
function Projects({
  importId,
  projects,
}: {
  importId: string;
  projects: ImportedProject[];
}) {
  const missing = projects.filter(
    (project) => project.instructions === "missing",
  ).length;
  return (
    <PageSection
      description={
        missing > 0
          ? "The export doesn't hold a project's name or instructions. Ask the project for them, one project at a time."
          : "Each project has its name and instructions."
      }
      title="Projects"
    >
      <PageRows>
        {projects.map((project, index) => (
          <React.Fragment key={project.botId}>
            {index > 0 ? <Separator /> : null}
            <Item
              data-project-instructions={project.instructions}
              render={
                <Link
                  params={{ importId, botId: project.botId }}
                  to="/settings/imports/$importId/projects/$botId"
                />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconRobot />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{project.name}</ItemTitle>
                <ItemDescription>
                  {project.instructions === "missing"
                    ? "Add its name and instructions"
                    : "Name and instructions added"}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </React.Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}

/** What a finished import brought: each kind it had any of, the connectors to reconnect, and its notes. */
function Summary({
  importId,
  summary,
}: {
  importId: string;
  summary: ImportSummary;
}) {
  const kinds = SUMMARY_KINDS.filter((kind) => {
    const count = summary[kind.key];
    return (
      kind.key === "conversations" ||
      count.added + count.updated + count.unchanged + count.skipped > 0
    );
  });
  const instructions = INSTRUCTIONS_SAID[summary.instructions];
  /*
   * Keys and tokens an app's settings held stay where they were, so those apps are connected again.
   * That is said with the connectors to reconnect, next to their Reconnect, and not at all when the import
   * brought none: on its own it asks the person to connect apps that aren't here.
   */
  const keysKept = summary.notes.filter((note) => note.code === KEYS_KEPT);
  const notes = summary.notes.filter((note) => note.code !== KEYS_KEPT);
  return (
    <>
      <PageSection title="What came in">
        <PageRows>
          {kinds.map((kind, index) => {
            const Icon = KIND_ICONS[kind.key];
            return (
              <React.Fragment key={kind.key}>
                {index > 0 ? <Separator /> : null}
                <Item data-summary-kind={kind.key} size="sm">
                  <ItemMedia variant="icon">
                    <Icon />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{KIND_TITLES[kind.key]}</ItemTitle>
                    <ItemDescription>
                      {countSaid(summary[kind.key])}
                      {kind.key === "routines" && summary.routines.added > 0
                        ? ". New routines are off until you turn them on."
                        : null}
                    </ItemDescription>
                  </ItemContent>
                </Item>
              </React.Fragment>
            );
          })}
          {instructions ? (
            <>
              <Separator />
              <Item data-summary-kind="instructions" size="sm">
                <ItemMedia variant="icon">
                  <IconNotes />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>Custom instructions</ItemTitle>
                  <ItemDescription>{instructions}</ItemDescription>
                </ItemContent>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      {summary.projects?.length ? (
        <Projects importId={importId} projects={summary.projects} />
      ) : null}
      {summary.reconnect.length > 0 ? (
        <PageSection
          description={
            keysKept.length > 0
              ? keysKept.map((note) => note.message).join(" ")
              : undefined
          }
          title="Connectors to reconnect"
        >
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconApps />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {summary.reconnect.length === 1
                    ? "1 connector to reconnect"
                    : `${summary.reconnect.length} connectors to reconnect`}
                </ItemTitle>
                <ItemDescription>
                  Sign-ins never come over from another assistant. Connect your
                  accounts again in OpenBot.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button render={<Link to="/reconnect" />} size="sm">
                  Reconnect
                </Button>
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
      {notes.length > 0 ? (
        <PageSection title="Notes">
          <PageRows>
            {/* A note is what an importer says about the export (a branch left out, a file
                missing), not a failure: its words are the server's sentence, drawn as they come. */}
            {notes.map(({ code, message: said }, index) => (
              <React.Fragment key={`${code}:${said}`}>
                {index > 0 ? <Separator /> : null}
                <Item data-note-code={code} size="sm">
                  <ItemMedia variant="icon">
                    <IconInfoCircle />
                  </ItemMedia>
                  <ItemContent>
                    <ItemDescription className="line-clamp-none text-foreground">
                      {said}
                    </ItemDescription>
                  </ItemContent>
                </Item>
              </React.Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}
