import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { IconAlertTriangle, IconArrowUpRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ArtifactDrawing } from "@openbot/shared/artifacts/tools";
import type { ArtifactSnapshot } from "@/lib/artifacts/card";
import {
  noteArtifactMadeFromDrawing,
  noteArtifactVersion,
} from "@/lib/artifacts/live";
import { artifactQueryOptions } from "@/lib/artifacts/queries";
import { artifactGone, artifactReadRefused } from "@/lib/artifacts/refusal";
import { kindName } from "@/lib/artifacts/words";
import { queryClient } from "@/query-client";
import { ArtifactGlimpse } from "./artifact-glimpse";
import { KindIcon } from "./kind-icon";

/**
 * An artifact a Bot made or changed, as it sits in the conversation: what it is, which version this
 * turn made, a glimpse of it, and Open.
 *
 * PINNED TO ITS VERSION. Drawn from the tool's result alone (`artifactSnapshotOf`), so a reopened
 * conversation draws the version that turn made, not what the artifact has become since; Open opens
 * the viewer on that version, with the newest one step away. When the artifact has moved on, the card
 * says so.
 *
 * Drawn for the narrow chat column: the glimpse across the top, the name and Open under it. The
 * glimpse opens the artifact too.
 *
 * Registered against the artifact tools' results, the same for a built-in Bot and a connected one:
 * the card reads the result, never who called the tool.
 */
export function ArtifactCard({
  artifact,
  onOpen,
  madeFrom,
  children,
}: {
  artifact: ArtifactSnapshot;
  /** What Open does. By default, the viewer opens in the panel beside the conversation. */
  onOpen?: (artifact: ArtifactSnapshot) => void;
  /** A create's drawing, whose canvas turns Make into Open once this card is drawn. */
  madeFrom?: ArtifactDrawing;
  /** Drawn inside the card, under its name: what a page's build warned about. */
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  const record = useQuery(artifactQueryOptions(artifact.id));

  // A card naming a newer version than the app has seen: an open viewer and the lists catch up.
  useEffect(() => {
    noteArtifactVersion(queryClient, {
      artifactId: artifact.id,
      version: artifact.version,
    });
  }, [artifact.id, artifact.version]);

  // Made from a drawing: the canvas showing it opens this artifact from now on.
  const drawingConversation = madeFrom?.conversationId;
  const drawingSurface = madeFrom?.surfaceId;
  useEffect(() => {
    if (drawingConversation && drawingSurface)
      noteArtifactMadeFromDrawing(queryClient, {
        conversationId: drawingConversation,
        surfaceId: drawingSurface,
      });
  }, [drawingConversation, drawingSurface]);

  const open = () => {
    if (onOpen) return onOpen(artifact);
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        artifact: artifact.id,
        artifactVersion: artifact.version,
        settings: undefined,
        watch: undefined,
        details: undefined,
      }),
    } as never);
  };

  // Only not found means gone. A refusal is the sign-in's, said as such (lib/artifacts/refusal.ts).
  const refused = artifactReadRefused(record.error);
  const unopenable = artifactGone(record.error)
    ? `“${artifact.title}” was deleted, or it isn't shared with you any more. Ask its owner to share it again.`
    : refused;
  const title = record.data?.title ?? artifact.title;
  const newer =
    record.data && record.data.currentVersion > artifact.version
      ? record.data.currentVersion
      : null;

  if (unopenable)
    return (
      <div
        className="my-2 flex w-full max-w-md items-center gap-3 rounded-xl border border-border border-dashed p-3 text-muted-foreground"
        data-slot="artifact-card"
        data-state={refused ? "refused" : "gone"}
        role="note"
      >
        <IconAlertTriangle aria-hidden className="size-5 shrink-0" />
        <p className="min-w-0 text-sm">{unopenable}</p>
      </div>
    );

  return (
    <Card
      className="my-2 w-full max-w-md overflow-hidden rounded-xl transition-colors hover:bg-muted"
      // What Files and links' Show in chat looks for (`lib/channels/show-in-chat.ts`).
      data-artifact-id={artifact.id}
      data-slot="artifact-card"
    >
      {/*
       * The glimpse opens it too, for the pointer. The keyboard and a screen reader have Open, so
       * the glimpse is not a second control to them.
       */}
      <div aria-hidden className="cursor-pointer" onClick={open}>
        <ArtifactGlimpse
          artifactId={artifact.id}
          kind={artifact.kind}
          title={title}
          version={artifact.version}
        />
      </div>
      <div className="flex items-center gap-3 border-border border-t p-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-background text-muted-foreground ring-1 ring-border">
          <KindIcon className="size-4" kind={artifact.kind} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm" title={title}>
            {title}
          </p>
          <p className="truncate text-muted-foreground text-xs">
            {kindName(artifact.kind)} · v{artifact.version}
            {artifact.restoredFrom && !artifact.note
              ? ` · Restored v${artifact.restoredFrom}`
              : null}
          </p>
          {artifact.note ? (
            // What changed, in full: a note is a sentence or two, and the narrow chat column would
            // cut it off on the line above.
            <p
              className="mt-0.5 break-words text-muted-foreground text-xs"
              data-slot="artifact-card-note"
            >
              {artifact.note}
            </p>
          ) : null}
          {newer ? (
            <p className="truncate text-muted-foreground text-xs">
              Updated since. v{newer} is the newest.
            </p>
          ) : null}
        </div>
        <Button
          aria-label={`Open ${title}`}
          onClick={open}
          size="sm"
          variant="outline"
        >
          Open
          <IconArrowUpRight data-icon="inline-end" />
        </Button>
      </div>
      {children}
    </Card>
  );
}
