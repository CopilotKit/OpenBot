import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type CommentSelection,
  CommentsPanel,
} from "@/components/artifacts/comments/comments-panel";
import {
  showAnchorWhenDrawn,
  textSelectionIn,
} from "@/components/artifacts/comments/selection";
import { PagePermissions } from "@/components/artifacts/page-consent/page-permissions";
import { ArtifactPresence } from "@/components/artifacts/presence/presence-avatars";
import { ShareDialog } from "@/components/artifacts/share/share-dialog";
import {
  IconArrowsMaximize,
  IconClock,
  IconCode,
  IconCopy,
  IconDots,
  IconFiles,
  IconLock,
  IconMessage,
  IconMessagePlus,
  IconPencil,
  IconPin,
  IconPinnedOff,
  IconShare,
  IconShieldCheck,
  IconTrash,
} from "@/components/icons";
import { copyText } from "@/components/settings/linked-accounts";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { commentThreadsQueryOptions } from "@/lib/artifacts/comments/queries";
import { accessEndedSentence, useArtifactEvents } from "@/lib/artifacts/events";
import { VIEWER_REFRESH_MS } from "@/lib/artifacts/live";
import {
  deleteArtifactMutationOptions,
  duplicateArtifactMutationOptions,
  forgetArtifact,
  restoreArtifactVersionMutationOptions,
  setArtifactPinnedMutationOptions,
} from "@/lib/artifacts/mutations";
import {
  type Artifact,
  artifactQueryOptions,
  artifactVersionQueryOptions,
  artifactVersionsQueryOptions,
} from "@/lib/artifacts/queries";
import {
  artifactReadRefused,
  SIGN_IN_CANT_SEE_ARTIFACTS,
} from "@/lib/artifacts/refusal";
import { sourceFiles } from "@/lib/artifacts/source";
import { kindName, sourceTabName, visibilityName } from "@/lib/artifacts/words";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { conversationAt } from "@/lib/channels/conversation-at";
import { conversationBotNames, sidebarTitle } from "@/lib/channels/label";
import { channelQueryOptions } from "@/lib/channels/queries";
import { ClientError } from "@/lib/client";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { KindIcon } from "../kind-icon";
import { ArtifactPreview, SourceView } from "./artifact-preview";
import { ChangesView } from "./changes-view";
import { DownloadMenu } from "./download-menu";
import { OVER_THE_PANEL } from "./over-the-panel";
import {
  RenameDialog,
  RestoreDialog,
  VersionHistoryDialog,
} from "./panel-parts";
import { VersionBar } from "./version-bar";

type Tab = "preview" | "source" | "changes" | "comments";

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
   * Somebody outside the organization, there by an invitation's code or a public link: the current
   * version only, to read and download. No versions, no source, no Duplicate, no Pin, no way into the
   * conversation it was made in.
   */
  outside?: boolean;
  /** Whether Open full screen is offered: from the panel, in the app. */
  fullScreen?: boolean;
  /**
   * Full page (`page`), what comes first in the header row, before the title: the way back, and the
   * sidebar's toggle when the sidebar is hidden.
   */
  leading?: ReactNode;
  /**
   * False on the artifacts host, which is not the app: nothing there leads into the app's own pages
   * (the conversation, a duplicate).
   */
  inApp?: boolean;
  /** Where a duplicate opens once it is made. */
  onOpenArtifact?: (artifactId: string) => void;
  /**
   * Where the person goes once they delete it: away from the viewer, which has nothing left to
   * show. Delete is offered only where this is given, and only to the owner.
   */
  onDeleted?: () => void | Promise<void>;
};

/** What a person reads when an artifact can't be opened: gone, or never theirs to open. */
export const NOT_THERE =
  "This artifact isn't there, or it hasn't been shared with you. Ask whoever sent you the link to share it.";

/**
 * What the viewer says when it can't read an artifact. Not there, not theirs, and (for somebody not
 * signed in on the artifacts host) not signed in are one answer: the artifact isn't there, or it
 * hasn't been shared with them. Only a failure to reach the server says something else.
 */
export function viewerFailure(error: unknown): string {
  // A sign-in that may not see artifacts at all is told so: the artifact may well be there.
  if (artifactReadRefused(error) === SIGN_IN_CANT_SEE_ARTIFACTS)
    return SIGN_IN_CANT_SEE_ARTIFACTS;
  if (
    error instanceof ClientError &&
    (error.status === 404 || error.status === 403 || error.status === 401)
  )
    return NOT_THERE;
  return loadFailure(
    error,
    "Couldn't load this artifact. Try again in a moment.",
  ) as string;
}

/**
 * An artifact, opened: the version on screen with its stepper, Preview and its source, what changed
 * against any earlier version, and what can be done with it (Share, Download, Restore an old version,
 * Duplicate, Copy, open full screen). The same viewer draws in the panel beside a conversation, on
 * the Artifacts page, full screen in the app, and on the artifacts host.
 *
 * LIVE. The record is asked about every few seconds while it is open, and at once when a Bot's tool
 * answer in the conversation names a newer version (`lib/artifacts/live.ts`): following the newest,
 * the viewer steps on to it and says so; on an older one it stays put and offers the newest. Its
 * socket (`useArtifactEvents`) reads who may see it again when that changes, and closes it when the
 * person's own access ends.
 */
export function ArtifactViewer(props: ArtifactViewerProps) {
  const { artifactId, outside = false } = props;
  const artifact = useQuery({
    ...artifactQueryOptions(artifactId),
    refetchInterval: VIEWER_REFRESH_MS,
  });
  const ended = useArtifactEvents(artifactId);
  if (ended)
    return (
      <div
        className="flex flex-col items-center gap-2 p-8 text-center"
        role="alert"
      >
        <IconLock aria-hidden className="size-6 text-muted-foreground" />
        <p className="text-sm">{accessEndedSentence(ended)}</p>
      </div>
    );
  if (artifact.isPending) return null;
  if (artifact.error)
    return (
      <p className="p-6 text-destructive text-sm" role="alert">
        {viewerFailure(artifact.error)}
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
  leading,
  inApp = true,
  onOpenArtifact,
  onDeleted,
}: ArtifactViewerProps & { artifact: Artifact; outside: boolean }) {
  const me = useQuery({ ...currentUserQueryOptions(), enabled: !outside }).data
    ?.id;
  const versions = useQuery({
    ...artifactVersionsQueryOptions(artifact.id),
    enabled: !outside,
  });
  const latest = artifact.currentVersion;
  // Somebody outside sees the current version, and no other.
  const shown =
    !outside && asked !== undefined && asked >= 1 && asked < latest
      ? asked
      : latest;
  const content = useQuery(artifactVersionQueryOptions(artifact.id, shown));
  const [tab, setTab] = useState<Tab>("preview");
  const [against, setAgainst] = useState<number | undefined>(undefined);
  const [sharing, setSharing] = useState(false);
  const [said, setSaid] = useState("");
  // What the person picked in the artifact to comment on, and Page permissions open.
  const [selection, setSelection] = useState<CommentSelection | null>(null);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);
  // Comments, presence and a page's capabilities are for people in the organization alone.
  const together = !outside;
  /*
   * The new design draws an artifact in the side panel its own way: a bar with the version, Edit,
   * Share and More, then Preview, Comments and Changes, and under the artifact the way to its
   * conversation and Download. Full screen, and for somebody outside, it is drawn as it always was.
   */
  const redesign = useRedesignDrawn();
  const handoff = redesign && place === "panel" && !outside;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [restoreAsked, setRestoreAsked] = useState(false);
  const openThreads = useQuery({
    ...commentThreadsQueryOptions(artifact.id, "open"),
    enabled: handoff,
  });
  const conversation = useQuery({
    ...channelQueryOptions(artifact.source?.conversationId ?? ""),
    enabled: handoff && inApp && artifact.source !== null,
  });
  // Follow a Bot rename in the sidebar's cached list without requesting a list for the viewer.
  const bots = useQuery({ ...agentListQueryOptions(), enabled: false });

  // The version list follows the record: a newer version named means the list is read again.
  const listed = versions.data?.[0]?.number;
  const refetchVersions = versions.refetch;
  useEffect(() => {
    if (listed !== undefined && listed < latest) void refetchVersions();
  }, [listed, latest, refetchVersions]);

  // Words picked in the artifact the viewer draws (a page's are its sandbox's): the next comment's quote.
  useEffect(() => {
    if (!together) return;
    const pick = () => {
      const picked = textSelectionIn(previewRef.current);
      if (picked) setSelection(picked);
    };
    document.addEventListener("selectionchange", pick);
    return () => document.removeEventListener("selectionchange", pick);
  }, [together]);

  // A new version landing is said, for a screen reader too.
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
  const canDelete = artifact.canDelete && !outside && inApp && !!onDeleted;

  const files = content.data
    ? sourceFiles(artifact.kind, content.data.content)
    : [];
  const comparedWith =
    against !== undefined && against < shown ? against : shown - 1;

  const doRestore = () =>
    restore.mutate(
      { artifactId: artifact.id, version: shown, current: latest },
      {
        onSuccess: (written) => {
          onVersionChange(undefined);
          toast.add({
            title: `Restored v${shown} as v${written.version.number}`,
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
        onSuccess: (written) => {
          toast.add({
            title: `Made “${written.artifact.title}”`,
            type: "success",
          });
          onOpenArtifact?.(written.artifact.id);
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

  // Full page, everything sits in one header row; in the panel, whose own header holds the title,
  // the version and the actions take a row and the tabs another.
  const wide = place === "page";

  const versionControl = outside ? (
    <p className="px-1 py-1.5 text-muted-foreground text-xs">
      {wide ? null : `${kindName(artifact.kind)} · `}
      Version {shown}
    </p>
  ) : (
    <VersionBar
      compact={wide}
      latest={latest}
      me={me}
      onShow={onVersionChange}
      shown={shown}
      versions={versions.data}
    />
  );

  const actions = (
    <>
      {together ? (
        <ArtifactPresence artifactId={artifact.id} className="mr-1" />
      ) : null}
      {artifact.canShare && !outside ? (
        <Button onClick={() => setSharing(true)} size="sm" variant="outline">
          <IconShare data-icon="inline-start" />
          Share
        </Button>
      ) : null}
      <DownloadMenu
        artifactId={artifact.id}
        kind={artifact.kind}
        version={shown}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button aria-label="More actions" size="icon-sm" variant="ghost" />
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
                  // Its Back then says "Back" and returns here, not to the Artifacts page.
                  state={{ artifactFromConversation: true }}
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
            {sourceTabName(artifact.kind) === "Code"
              ? "Copy code"
              : "Copy contents"}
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
              {/*
               * Pinned or unpinned from the press, and waiting while the server decides; a refusal
               * puts it back and says the server's sentence, as Duplicate's and Restore's do.
               */}
              <DropdownMenuItem
                disabled={pin.isPending}
                onClick={() =>
                  pin.mutate(
                    {
                      artifactId: artifact.id,
                      pinned: !artifact.pinned,
                    },
                    {
                      onError: (error) =>
                        toast.add({ title: failureSaid(error), type: "error" }),
                    },
                  )
                }
              >
                {artifact.pinned ? <IconPinnedOff /> : <IconPin />}
                {artifact.pinned ? "Unpin" : "Pin"}
              </DropdownMenuItem>
              {artifact.kind === "page" ? (
                <DropdownMenuItem onClick={() => setPermissionsOpen(true)}>
                  <IconShieldCheck />
                  Page permissions
                </DropdownMenuItem>
              ) : null}
              {artifact.source && inApp ? (
                <>
                  <DropdownMenuSeparator />
                  {/*
                   * At the message that made it, where the server knows it (`conversationAt`), as
                   * the design's Show in conversation lands on the source and marks it.
                   */}
                  <DropdownMenuItem
                    render={
                      <Link
                        {...conversationAt(
                          artifact.source.conversationId,
                          artifact.source.messageId,
                        )}
                      />
                    }
                  >
                    <IconMessage />
                    {redesign ? "Show in conversation" : "Go to conversation"}
                  </DropdownMenuItem>
                </>
              ) : null}
              {canDelete ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => setDeleting(true)}
                    variant="destructive"
                  >
                    <IconTrash />
                    Delete
                  </DropdownMenuItem>
                </>
              ) : null}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  const preview = content.data ? (
    <ArtifactPreview
      artifactId={artifact.id}
      collaborate={together}
      content={content.data.content}
      contentUrl={content.data.contentUrl}
      conversationId={artifact.source?.conversationId ?? null}
      files={files}
      kind={artifact.kind}
      title={artifact.title}
      version={shown}
    />
  ) : null;
  // A typed kind is drawn by our own renderers, which bring no gutter of their own: the viewer gives
  // them one, as it gives its toolbar, so a document's text, a deck's slide or a dashboard's cards
  // never sit against the panel's edge. A page fills its frame, edge to edge, as it was built.
  const previewClass = cn(
    "min-h-0 flex-1",
    artifact.kind === "page" ? "flex flex-col" : "overflow-y-auto p-4",
  );

  // Full screen has room for the comments beside the artifact; the panel keeps them in a tab.
  const comments = together ? (
    <CommentsPanel
      artifactId={artifact.id}
      currentVersion={shown}
      madeByBot={artifact.source !== null}
      onClearSelection={() => setSelection(null)}
      onSelectAnchor={(anchor) => {
        setTab("preview");
        showAnchorWhenDrawn(() => previewRef.current, anchor);
      }}
      selection={selection}
    />
  ) : null;

  // Wide, Comments sits beside the artifact, so its tab is for a window too narrow for that.
  const tabsList = (
    <TabsList>
      <TabsTrigger value="preview">Preview</TabsTrigger>
      <TabsTrigger value="source">{sourceTabName(artifact.kind)}</TabsTrigger>
      <TabsTrigger value="changes">Changes</TabsTrigger>
      <TabsTrigger className={wide ? "lg:hidden" : undefined} value="comments">
        Comments
      </TabsTrigger>
    </TabsList>
  );
  const commentOnThis =
    selection && tab !== "comments" ? (
      <Button
        className={wide ? "lg:hidden" : undefined}
        onClick={() => setTab("comments")}
        size="sm"
        variant="outline"
      >
        <IconMessagePlus data-icon="inline-start" />
        Comment on this
      </Button>
    ) : null;
  const older =
    shown < latest && !outside ? (
      <OlderVersion
        canRestore={artifact.canEdit}
        latest={latest}
        onLatest={() => onVersionChange(undefined)}
        onRestore={doRestore}
        restoring={restore.isPending}
        shown={shown}
      />
    ) : null;

  const header = wide ? (
    <div className="flex flex-col border-border border-b">
      {/* One row: the title on the left, the tabs, then the version and what can be done with it.
          A narrow window wraps it, the tabs first. */}
      <div
        className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5"
        data-slot="artifact-viewer-header"
      >
        {leading ? (
          <div className="flex shrink-0 items-center gap-0.5">{leading}</div>
        ) : null}
        <ViewerTitle artifact={artifact} outside={outside} />
        {outside ? null : (
          <div className="flex items-center gap-2">
            {tabsList}
            {commentOnThis}
          </div>
        )}
        <div className="ml-auto flex items-center gap-1">
          {versionControl}
          {actions}
        </div>
      </div>
      {older ? <div className="px-3 pb-2">{older}</div> : null}
    </div>
  ) : (
    <div className="flex flex-col gap-2 border-border border-b px-3 pt-1 pb-2">
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        {versionControl}
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </div>
      {older}
    </div>
  );

  const dialogs = (
    <ViewerDialogs
      artifact={artifact}
      canDelete={canDelete}
      deleting={deleting}
      onDeleted={onDeleted}
      outside={outside}
      permissionsOpen={permissionsOpen}
      setDeleting={setDeleting}
      setPermissionsOpen={setPermissionsOpen}
      setSharing={setSharing}
      sharing={sharing}
      together={together}
    />
  );

  if (handoff) {
    const openCount = openThreads.data?.length ?? 0;
    const source = conversation.data;
    const conversationName = source
      ? sidebarTitle(source, conversationBotNames(source, bots.data))
      : null;
    return (
      <div className="artifact-panel" data-slot="artifact-viewer">
        <p aria-live="polite" className="sr-only" role="status">
          {said}
        </p>
        <div className="artifact-bar">
          <button
            aria-haspopup="dialog"
            className="artifact-act"
            onClick={() => setHistoryOpen(true)}
            type="button"
          >
            <IconClock aria-hidden />
            Version {shown}
          </button>
          <span className="artifact-bar-gap" />
          <ArtifactPresence artifactId={artifact.id} />
          {shown === latest && artifact.canEdit ? (
            <Button
              aria-label="Edit artifact"
              className="artifact-glyph"
              onClick={() => setRenaming(true)}
              size="icon"
              variant="ghost"
            >
              <IconPencil />
            </Button>
          ) : null}
          {artifact.canShare ? (
            <button
              aria-haspopup="dialog"
              className="artifact-act"
              onClick={() => setSharing(true)}
              type="button"
            >
              <IconShare aria-hidden />
              Share
            </button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label="Artifact options"
                  className="artifact-glyph"
                  size="icon"
                  variant="ghost"
                />
              }
            >
              <IconDots />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuItem onClick={() => setHistoryOpen(true)}>
                <IconClock />
                <span className="flex-1">Version history</span>
                <span className="text-muted-foreground text-xs">
                  Version {shown} of {latest}
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={pin.isPending}
                onClick={() =>
                  pin.mutate(
                    { artifactId: artifact.id, pinned: !artifact.pinned },
                    {
                      onError: (error) =>
                        toast.add({ title: failureSaid(error), type: "error" }),
                    },
                  )
                }
              >
                {artifact.pinned ? <IconPinnedOff /> : <IconPin />}
                {artifact.pinned ? "Unpin artifact" : "Pin artifact"}
              </DropdownMenuItem>
              {inApp ? (
                <DropdownMenuItem
                  disabled={duplicate.isPending}
                  onClick={doDuplicate}
                >
                  <IconFiles />
                  Make a copy
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                disabled={files.length === 0}
                onClick={() => void doCopy()}
              >
                <IconCopy />
                Copy text
              </DropdownMenuItem>
              {/* What it is made of, a tab today: the design keeps three tabs, so it is asked for here. */}
              <DropdownMenuItem
                disabled={files.length === 0}
                onClick={() => setTab("source")}
              >
                <IconCode />
                {sourceTabName(artifact.kind) === "Code"
                  ? "Show code"
                  : "Show source"}
              </DropdownMenuItem>
              {fullScreen && inApp ? (
                <DropdownMenuItem
                  render={
                    <Link
                      params={{ artifactId: artifact.id }}
                      search={{ version: asked }}
                      state={{ artifactFromConversation: true }}
                      to="/artifacts/$artifactId"
                    />
                  }
                >
                  <IconArrowsMaximize />
                  Open full screen
                </DropdownMenuItem>
              ) : null}
              {artifact.kind === "page" ? (
                <DropdownMenuItem onClick={() => setPermissionsOpen(true)}>
                  <IconShieldCheck />
                  Page permissions
                </DropdownMenuItem>
              ) : null}
              {canDelete ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => setDeleting(true)}
                    variant="destructive"
                  >
                    <IconTrash />
                    Delete artifact
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <Tabs
          className="artifact-tabbed"
          onValueChange={(value) => setTab(value as Tab)}
          value={tab}
        >
          <TabsList
            aria-label="Artifact view"
            className="artifact-tabs"
            variant="line"
          >
            <TabsTrigger value="preview">Preview</TabsTrigger>
            <TabsTrigger value="comments">
              {openCount > 0 ? `Comments ${openCount}` : "Comments"}
            </TabsTrigger>
            {latest > 1 ? (
              <TabsTrigger value="changes">Changes</TabsTrigger>
            ) : null}
          </TabsList>
          {shown < latest ? (
            <div className="artifact-old" data-slot="artifact-older-version">
              <p className="artifact-old-said">
                You’re viewing version {shown} of {latest}.
              </p>
              {artifact.canEdit ? (
                <button
                  className="artifact-act"
                  disabled={restore.isPending}
                  onClick={() => setRestoreAsked(true)}
                  type="button"
                >
                  Restore
                </button>
              ) : null}
              <button
                className="artifact-act"
                onClick={() => onVersionChange(undefined)}
                type="button"
              >
                View latest
              </button>
            </div>
          ) : null}
          <VersionBody content={content}>
            <TabsContent className="artifact-tab" value="preview">
              <div
                className="artifact-preview"
                data-kind={artifact.kind}
                ref={previewRef}
              >
                {preview}
              </div>
              <div className="artifact-after">
                {artifact.source && inApp ? (
                  <Link
                    className="artifact-row"
                    // At the message that made it, landed on and marked (`conversationAt`).
                    {...conversationAt(
                      artifact.source.conversationId,
                      artifact.source.messageId,
                    )}
                  >
                    <IconMessage aria-hidden className="artifact-row-icon" />
                    <span className="artifact-row-text">
                      <b>Show in conversation</b>
                      {conversationName ? <em>{conversationName}</em> : null}
                    </span>
                  </Link>
                ) : null}
                <DownloadMenu
                  artifactId={artifact.id}
                  kind={artifact.kind}
                  row
                  version={shown}
                />
              </div>
            </TabsContent>
            <TabsContent className="artifact-tab" value="comments">
              <CommentsPanel
                artifactId={artifact.id}
                currentVersion={shown}
                madeByBot={artifact.source !== null}
                onClearSelection={() => setSelection(null)}
                onSelectAnchor={(anchor) => {
                  setTab("preview");
                  showAnchorWhenDrawn(() => previewRef.current, anchor);
                }}
                panel
                selection={selection}
              />
            </TabsContent>
            <TabsContent className="artifact-tab" value="changes">
              <ChangesView
                against={comparedWith}
                artifactId={artifact.id}
                files={files}
                kind={artifact.kind}
                onAgainstChange={setAgainst}
                version={shown}
              />
            </TabsContent>
            <TabsContent
              aria-label={sourceTabName(artifact.kind)}
              className="artifact-tab"
              value="source"
            >
              <SourceView files={files} />
            </TabsContent>
          </VersionBody>
        </Tabs>
        <VersionHistoryDialog
          latest={latest}
          me={me}
          onOpenChange={setHistoryOpen}
          onShow={onVersionChange}
          open={historyOpen}
          shown={shown}
          versions={versions.data}
        />
        {artifact.canEdit ? (
          <RenameDialog
            artifact={artifact}
            onOpenChange={setRenaming}
            open={renaming}
          />
        ) : null}
        <RestoreDialog
          onOpenChange={setRestoreAsked}
          onRestore={doRestore}
          open={restoreAsked}
          restoring={restore.isPending}
          version={shown}
        />
        {dialogs}
      </div>
    );
  }

  return (
    <div
      // One page: the artifact, its header and its comments on the card level, split by two lines.
      className="flex h-full min-h-0 flex-1 flex-col bg-card"
      data-slot="artifact-viewer"
    >
      <p aria-live="polite" className="sr-only" role="status">
        {said}
      </p>
      {outside ? (
        <>
          {header}
          <VersionBody content={content}>
            <div className={previewClass}>{preview}</div>
          </VersionBody>
        </>
      ) : (
        <Tabs
          className="min-h-0 flex-1 gap-0"
          onValueChange={(value) => setTab(value as Tab)}
          value={tab}
        >
          {header}
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              wide && "lg:flex-row",
            )}
          >
            {/* min-w-0: wide, the artifact and its comments share a row, and what the artifact holds
                (a deck drawn at its own size, a wide sheet) must not push the comments off screen. */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {wide ? null : (
                <div className="flex flex-wrap items-center gap-2 px-3 pt-2">
                  {tabsList}
                  {commentOnThis}
                </div>
              )}
              <VersionBody content={content}>
                <TabsContent className={previewClass} value="preview">
                  {/* Where words picked in a document, deck or dashboard become a comment's quote. */}
                  <div className="contents" ref={previewRef}>
                    {preview}
                  </div>
                </TabsContent>
                <TabsContent
                  className="min-h-0 overflow-y-auto p-3"
                  value="comments"
                >
                  {comments}
                </TabsContent>
                <TabsContent className="min-h-0 overflow-y-auto" value="source">
                  <SourceView files={files} />
                </TabsContent>
                <TabsContent
                  className="min-h-0 overflow-y-auto"
                  value="changes"
                >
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
            </div>
            {wide ? (
              // Full screen and wide, the comments sit beside the artifact rather than behind a tab.
              <aside
                aria-label="Comments beside the artifact"
                className="hidden min-h-0 w-96 shrink-0 overflow-y-auto border-border border-l p-3 lg:block"
              >
                {comments}
              </aside>
            ) : null}
          </div>
        </Tabs>
      )}
      {dialogs}
    </div>
  );
}

/** The dialogs an opened artifact can raise, in either layout. */
function ViewerDialogs({
  artifact,
  outside,
  together,
  canDelete,
  permissionsOpen,
  setPermissionsOpen,
  deleting,
  setDeleting,
  sharing,
  setSharing,
  onDeleted,
}: {
  artifact: Artifact;
  outside: boolean;
  together: boolean;
  canDelete: boolean;
  permissionsOpen: boolean;
  setPermissionsOpen: (open: boolean) => void;
  deleting: boolean;
  setDeleting: (open: boolean) => void;
  sharing: boolean;
  setSharing: (open: boolean) => void;
  onDeleted: ArtifactViewerProps["onDeleted"];
}) {
  const remove = useMutation(deleteArtifactMutationOptions(queryClient));
  return (
    <>
      {together && artifact.kind === "page" ? (
        <Dialog onOpenChange={setPermissionsOpen} open={permissionsOpen}>
          <DialogContent overlayClassName={OVER_THE_PANEL}>
            <DialogHeader>
              <DialogTitle>Page permissions</DialogTitle>
              <DialogDescription>
                What this page may use for you. Ask again to have it ask you the
                next time.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="mt-4 overflow-y-auto">
              <PagePermissions artifactId={artifact.id} />
            </DialogBody>
          </DialogContent>
        </Dialog>
      ) : null}
      {canDelete ? (
        <Dialog
          onOpenChange={(next) => (next ? undefined : setDeleting(false))}
          open={deleting}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete “{artifact.title}”?</DialogTitle>
              <DialogDescription>
                Every version, its comments and its link go for everyone it was
                shared with. You can't undo this.
              </DialogDescription>
            </DialogHeader>
            {remove.error ? (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(remove.error)}
              </p>
            ) : null}
            <DialogFooter className="mt-4">
              <Button
                onClick={() => setDeleting(false)}
                size="sm"
                variant="outline"
              >
                Cancel
              </Button>
              <Button
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate(
                    { artifactId: artifact.id },
                    {
                      onSuccess: () => {
                        setDeleting(false);
                        toast.add({
                          title: `Deleted “${artifact.title}”`,
                          type: "success",
                        });
                        // Away first, then drop its reads: the viewer never reads it again.
                        void Promise.resolve(onDeleted?.()).then(() =>
                          forgetArtifact(queryClient, artifact.id),
                        );
                      },
                    },
                  )
                }
                size="sm"
                variant="destructive"
              >
                {remove.isPending ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {artifact.canShare && !outside ? (
        <ShareDialog
          artifactId={artifact.id}
          onOpenChange={setSharing}
          open={sharing}
          title={artifact.title}
        />
      ) : null}
    </>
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

/**
 * Full screen, the viewer names the artifact itself, at the start of its header row: its kind, its
 * title, and then who can open it and whose it is, which give way first when the row is short.
 */
function ViewerTitle({
  artifact,
  outside,
}: {
  artifact: Artifact;
  outside: boolean;
}) {
  const owner = artifact.owner.name;
  const about = [
    kindName(artifact.kind),
    outside ? null : visibilityName(artifact.visibility),
    outside || !owner ? null : owner,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="flex min-w-0 flex-1 basis-40 items-center gap-2 px-1">
      <KindIcon
        className="size-4 shrink-0 text-muted-foreground"
        kind={artifact.kind}
      />
      <h1 className="min-w-0 truncate font-medium text-sm">{artifact.title}</h1>
      <p className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
        {about}
      </p>
    </div>
  );
}

/** The panel's own title for an artifact: its kind and its title, beside the panel's close button. */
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
