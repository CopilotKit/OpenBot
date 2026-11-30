import {
  IconArrowsMaximize,
  IconCopy,
  IconDots,
  IconFiles,
  IconMessage,
  IconPin,
  IconPinnedOff,
  IconShare,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ShareDialog } from "@/components/artifacts/share/share-dialog";
import { copyText } from "@/components/settings/linked-accounts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { VIEWER_REFRESH_MS } from "@/lib/artifacts/live";
import {
  duplicateArtifactMutationOptions,
  restoreArtifactVersionMutationOptions,
  setArtifactPinnedMutationOptions,
} from "@/lib/artifacts/mutations";
import {
  type Artifact,
  artifactQueryOptions,
  artifactVersionQueryOptions,
  artifactVersionsQueryOptions,
} from "@/lib/artifacts/queries";
import { sourceFiles } from "@/lib/artifacts/source";
import {
  kindName,
  sourceTabName,
  VISIBILITY_NAMES,
} from "@/lib/artifacts/words";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { ClientError } from "@/lib/client";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { KindIcon } from "../kind-icon";
import { ArtifactPreview, SourceView } from "./artifact-preview";
import { ChangesView } from "./changes-view";
import { DownloadMenu } from "./download-menu";
import { VersionBar } from "./version-bar";

type Tab = "preview" | "source" | "changes";

export type ArtifactViewerProps = {
  artifactId: string;
  /** The version asked for (a chat card's, the address's); undefined follows the newest. */
  version: number | undefined;
  onVersionChange: (version: number | undefined) => void;
  /**
   * Where it is drawn: in the panel beside a conversation or a list (`panel`), where the panel's
   * own header carries the title, or full screen (`page`), where the viewer draws it.
   */
  place: "panel" | "page";
  /**
   * Somebody outside the organization, there by an invite's code or a public link: no Duplicate,
   * no Pin, no way to the conversation, and the artifact is labelled as made by a Bot.
   */
  outside?: boolean;
  /** Whether Open full screen is offered: from the panel, in the app. */
  fullScreen?: boolean;
  /**
   * False on the artifacts host, which is not the app: nothing there leads into the app's own pages
   * (the conversation, a duplicate).
   */
  inApp?: boolean;
  /** Where a duplicate opens once it is made. */
  onOpenArtifact?: (artifactId: string) => void;
};

/** What a person reads when an artifact can't be opened: gone, or never theirs to open. */
export const NOT_THERE =
  "This artifact isn't there, or it hasn't been shared with you.";

function failureOf(error: unknown): string {
  if (
    error instanceof ClientError &&
    (error.status === 404 || error.status === 403)
  )
    return NOT_THERE;
  return loadFailure(error, "Couldn't load this artifact.") as string;
}

/**
 * An artifact, opened: the version on screen with its stepper, Preview and its source, what changed
 * against any earlier version, and what can be done with it (Share, Download, Restore an old version,
 * Duplicate, Copy, open full screen). The same viewer draws in the panel beside a conversation, on
 * the Artifacts page, full screen in the app, and on the artifacts host for people outside.
 *
 * LIVE. The record is read again every few seconds while it is open, and at once when a Bot's tool
 * result or the socket names a newer version (`lib/artifacts/live.ts`). Following the newest, the
 * viewer steps on to it and says so; looking at an older one, it stays put and offers the newest.
 */
export function ArtifactViewer(props: ArtifactViewerProps) {
  const { artifactId, outside = false } = props;
  const artifact = useQuery({
    ...artifactQueryOptions(artifactId),
    refetchInterval: VIEWER_REFRESH_MS,
  });
  if (artifact.isPending) return null;
  if (artifact.error)
    return (
      <p className="p-6 text-destructive text-sm" role="alert">
        {failureOf(artifact.error)}
      </p>
    );
  return <Opened {...props} artifact={artifact.data} outside={outside} />;
}

function Opened({
  artifact,
  version: asked,
  onVersionChange,
  place,
  outside,
  fullScreen,
  inApp = true,
  onOpenArtifact,
}: ArtifactViewerProps & { artifact: Artifact; outside: boolean }) {
  const me = useQuery({ ...currentUserQueryOptions(), enabled: !outside }).data
    ?.id;
  const versions = useQuery({
    ...artifactVersionsQueryOptions(artifact.id),
    enabled: !outside,
  });
  const latest = artifact.latestVersion;
  // Somebody outside sees the version shared with them, and no other.
  const shown = outside
    ? (artifact.sharedVersion ?? latest)
    : asked !== undefined && asked >= 1 && asked < latest
      ? asked
      : latest;
  const content = useQuery(artifactVersionQueryOptions(artifact.id, shown));
  const [tab, setTab] = useState<Tab>("preview");
  const [against, setAgainst] = useState<number | undefined>(undefined);
  const [sharing, setSharing] = useState(false);
  const [said, setSaid] = useState("");

  // The versions list follows the record: a newer version named means the list is read again.
  const listed = versions.data?.[0]?.version;
  const refetchVersions = versions.refetch;
  useEffect(() => {
    if (listed !== undefined && listed < latest) void refetchVersions();
  }, [listed, latest, refetchVersions]);

  // A new version landing while the newest is followed is said, for a screen reader too.
  const seen = useRef(latest);
  useEffect(() => {
    if (latest > seen.current) {
      setSaid(
        asked === undefined
          ? `Updated to version ${latest}.`
          : `Version ${latest} is ready.`,
      );
      seen.current = latest;
    }
  }, [latest, asked]);

  const restore = useMutation(
    restoreArtifactVersionMutationOptions(queryClient),
  );
  const duplicate = useMutation(duplicateArtifactMutationOptions(queryClient));
  const pin = useMutation(setArtifactPinnedMutationOptions(queryClient));

  const files = content.data
    ? sourceFiles(artifact.kind, content.data.content)
    : [];
  const comparedWith =
    against !== undefined && against < shown ? against : shown - 1;

  const doRestore = () =>
    restore.mutate(
      { artifactId: artifact.id, version: shown, ifVersion: latest },
      {
        onSuccess: (restored) => {
          onVersionChange(undefined);
          toast.add({
            title: `Restored v${shown} as v${restored.latestVersion}`,
            type: "success",
          });
        },
        onError: (error) =>
          toast.add({
            title:
              error instanceof ClientError && error.status === 412
                ? "A newer version landed first. Look at it, then restore again."
                : failureSaid(error),
            type: "error",
          }),
      },
    );

  const doDuplicate = () =>
    duplicate.mutate(
      { artifactId: artifact.id, version: shown },
      {
        onSuccess: (copy) => {
          toast.add({ title: `Made “${copy.title}”`, type: "success" });
          onOpenArtifact?.(copy.id);
        },
        onError: (error) =>
          toast.add({ title: failureSaid(error), type: "error" }),
      },
    );

  const doCopy = async () => {
    const text = files.map((file) => file.text).join("\n\n");
    const copied = await copyText(text, navigator.clipboard);
    toast.add(
      copied
        ? { title: "Copied", type: "success" }
        : { title: "Couldn't copy. Try again.", type: "error" },
    );
  };

  const toolbar = (
    <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
      {outside ? (
        <p className="py-1 text-muted-foreground text-xs">
          {kindName(artifact.kind)} · Version {shown}
        </p>
      ) : (
        <VersionBar
          latest={latest}
          me={me}
          onShow={onVersionChange}
          shown={shown}
          versions={versions.data}
        />
      )}
      <div className="ml-auto flex items-center gap-1">
        {artifact.canShare && !outside ? (
          <Button onClick={() => setSharing(true)} size="sm" variant="outline">
            <IconShare data-icon="inline-start" />
            Share
          </Button>
        ) : null}
        <DownloadMenu
          artifactId={artifact.id}
          kind={artifact.kind}
          title={artifact.title}
          version={shown}
        />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label="More actions"
                size="icon-sm"
                variant="ghost"
              />
            }
          >
            <IconDots />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {fullScreen && inApp ? (
              <DropdownMenuItem
                render={
                  <Link
                    params={{ artifactId: artifact.id }}
                    search={{ version: asked }}
                    to="/artifacts/$artifactId"
                  />
                }
              >
                <IconArrowsMaximize />
                Open full screen
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              disabled={files.length === 0}
              onClick={() => void doCopy()}
            >
              <IconCopy />
              Copy{" "}
              {sourceTabName(artifact.kind) === "Code" ? "code" : "contents"}
            </DropdownMenuItem>
            {outside ? null : (
              <>
                {inApp ? (
                  <DropdownMenuItem
                    disabled={duplicate.isPending}
                    onClick={doDuplicate}
                  >
                    <IconFiles />
                    Duplicate
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  onClick={() =>
                    pin.mutate({
                      artifactId: artifact.id,
                      pinned: !artifact.pinned,
                    })
                  }
                >
                  {artifact.pinned ? <IconPinnedOff /> : <IconPin />}
                  {artifact.pinned ? "Unpin" : "Pin"}
                </DropdownMenuItem>
                {artifact.conversationId && inApp ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      render={
                        <Link
                          params={{ channelId: artifact.conversationId }}
                          to="/channel/$channelId"
                        />
                      }
                    >
                      <IconMessage />
                      Go to conversation
                    </DropdownMenuItem>
                  </>
                ) : null}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col"
      data-slot="artifact-viewer"
    >
      <p aria-live="polite" className="sr-only" role="status">
        {said}
      </p>
      <div className="flex flex-col gap-2 border-border border-b px-3 pb-2">
        {place === "page" ? (
          <ViewerTitle artifact={artifact} outside={outside} />
        ) : null}
        {toolbar}
        {shown < latest && !outside ? (
          <OlderVersion
            canRestore={artifact.canEdit && !outside}
            latest={latest}
            onLatest={() => onVersionChange(undefined)}
            onRestore={doRestore}
            restoring={restore.isPending}
            shown={shown}
          />
        ) : null}
      </div>
      {outside ? (
        <VersionBody content={content}>
          <div
            className={cn(
              "min-h-0 flex-1",
              artifact.kind === "page" ? "flex flex-col" : "overflow-y-auto",
            )}
          >
            {content.data ? (
              <ArtifactPreview
                content={content.data.content}
                files={files}
                kind={artifact.kind}
                link={artifact.link}
                title={artifact.title}
                version={shown}
              />
            ) : null}
          </div>
        </VersionBody>
      ) : (
        <Tabs
          className="min-h-0 flex-1 gap-0"
          onValueChange={(value) => setTab(value as Tab)}
          value={tab}
        >
          <div className="px-3 pt-2">
            <TabsList>
              <TabsTrigger value="preview">Preview</TabsTrigger>
              <TabsTrigger value="source">
                {sourceTabName(artifact.kind)}
              </TabsTrigger>
              <TabsTrigger value="changes">Changes</TabsTrigger>
            </TabsList>
          </div>
          <VersionBody content={content}>
            <TabsContent
              className={cn(
                "min-h-0",
                artifact.kind === "page" ? "flex flex-col" : "overflow-y-auto",
              )}
              value="preview"
            >
              {content.data ? (
                <ArtifactPreview
                  content={content.data.content}
                  files={files}
                  kind={artifact.kind}
                  link={artifact.link}
                  title={artifact.title}
                  version={shown}
                />
              ) : null}
            </TabsContent>
            <TabsContent className="min-h-0 overflow-y-auto" value="source">
              <SourceView files={files} />
            </TabsContent>
            <TabsContent className="min-h-0 overflow-y-auto" value="changes">
              <ChangesView
                against={comparedWith}
                artifactId={artifact.id}
                files={files}
                kind={artifact.kind}
                onAgainstChange={setAgainst}
                version={shown}
              />
            </TabsContent>
          </VersionBody>
        </Tabs>
      )}
      {artifact.canShare && !outside ? (
        <ShareDialog
          artifactId={artifact.id}
          onOpenChange={setSharing}
          open={sharing}
          title={artifact.title}
        />
      ) : null}
    </div>
  );
}

/** The version's content, or what to say while it can't be shown. */
function VersionBody({
  content,
  children,
}: {
  content: { isPending: boolean; error: Error | null };
  children: ReactNode;
}) {
  if (content.isPending) return null;
  if (content.error)
    return (
      <p className="p-4 text-destructive text-sm" role="alert">
        {failureSaid(content.error)}
      </p>
    );
  return <>{children}</>;
}

function OlderVersion({
  shown,
  latest,
  canRestore,
  restoring,
  onRestore,
  onLatest,
}: {
  shown: number;
  latest: number;
  canRestore: boolean;
  restoring: boolean;
  onRestore: () => void;
  onLatest: () => void;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-2"
      data-slot="artifact-older-version"
    >
      <p className="min-w-0 text-sm">
        You're looking at v{shown}. The newest is v{latest}.
      </p>
      <div className="flex items-center gap-1.5">
        <Button onClick={onLatest} size="sm" variant="ghost">
          Show newest
        </Button>
        {canRestore ? (
          <Button disabled={restoring} onClick={onRestore} size="sm">
            {restoring ? "Restoring…" : `Restore v${shown}`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Full screen, the viewer names the artifact itself: its kind, its title, who can open it. */
function ViewerTitle({
  artifact,
  outside,
}: {
  artifact: Artifact;
  outside: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 pt-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-background text-muted-foreground ring-1 ring-border">
        <KindIcon className="size-4" kind={artifact.kind} />
      </span>
      <div className="min-w-0 flex-1">
        <h1 className="truncate font-semibold text-lg tracking-tight">
          {artifact.title}
        </h1>
        <p className="truncate text-muted-foreground text-xs">
          {kindName(artifact.kind)}
          {outside ? null : ` · ${VISIBILITY_NAMES[artifact.visibility] ?? ""}`}
          {outside ? null : ` · ${artifact.owner.name}`}
        </p>
      </div>
    </div>
  );
}

/**
 * The panel's own title for an artifact: its kind and its title, beside the panel's close button.
 */
export function ArtifactPanelTitle({ artifactId }: { artifactId: string }) {
  const artifact = useQuery(artifactQueryOptions(artifactId));
  if (!artifact.data) return <span className="px-2 text-sm">Artifact</span>;
  return (
    <span className="flex min-w-0 items-center gap-2 px-2">
      <KindIcon
        className="size-4 shrink-0 text-muted-foreground"
        kind={artifact.data.kind}
      />
      <span className="truncate font-medium text-sm">
        {artifact.data.title}
      </span>
    </span>
  );
}
