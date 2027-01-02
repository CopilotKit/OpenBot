import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { ArtifactGlimpse } from "@/components/artifacts/artifact-glimpse";
import { KindIcon } from "@/components/artifacts/kind-icon";
import {
  IconCanvas,
  IconChevronRight,
  IconCopy,
  IconFiles,
  IconLink,
  IconMessage,
  IconPlus,
  IconStack2,
  IconWorld,
} from "@/components/icons";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  AfterList,
  PlanEmpty,
  PlanRowButton,
  RowChevron,
  RowIcon,
  RowWords,
} from "@/components/planning/rows";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import type {
  ConversationFileItem,
  ConversationFileSourcePage,
} from "@/lib/api/generated/model";
import { kindName } from "@/lib/artifacts/words";
import {
  type ArtifactItem,
  conversationFilesQueryOptions,
  type FileItem,
  type FilesSections as FilesSectionsData,
  filesSections,
  type LinkItem,
  type MadeItem,
  noFiles,
  openableUrl,
  type SourceItem,
  viewedFileOf,
} from "@/lib/channels/conversation-files";
import type { ChatPlace } from "@/lib/channels/show-in-chat";
import { fileSize, kindLabel } from "@/lib/computers/sent-file";
import {
  useOffersConversationFiles,
  useRedesign,
} from "@/lib/deployment/queries";
import {
  attachInMessageBox,
  useMessageBoxTakesFiles,
} from "@/lib/hotkeys/type-to-focus";
import { failureSaid } from "@/lib/load-failure";
import { relativeTimeShort } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { FileTypeIcon } from "./file-icon";
import { FileViewer, type ViewedFile } from "./file-viewer";

/**
 * A CONVERSATION'S FILES AND LINKS, in one place, as Claude's Activity panel, Slack's "Files & links"
 * and iMessage's Details list them (asked for in dogfooding, 2026-12-14).
 *
 * In Claude's order: what was made in the chat (Claude's Outputs: the Bots' artifacts and files, the
 * newest artifact as a larger card), the person's uploads, then what Claude lists under "Used in this
 * session": here the links said in the conversation (Slack's and iMessage's Links, which Claude
 * doesn't keep) and the sites the Bots read. Each newest first. Opening an item does what its card in
 * the transcript does: a file opens in the app's file viewer with its Download, an artifact in the
 * panel beside the conversation, a link or a page in a new tab. Every item can also be shown where it
 * was said (Show in chat, as Slack and iMessage offer).
 *
 * Read from listConversationFiles, for a built-in Bot and a connected one alike: the server keeps the
 * list from what every Bot's turn said and did.
 */

/** What opening an item does, given by where the list is drawn. */
export type FilesActions = {
  openArtifact: (artifactId: string) => void;
  /** `place`: where the file is in the transcript, for its page's Show in conversation. */
  openFile: (file: ViewedFile, place?: ChatPlace) => void;
  /**
   * In the new design's side panel, where the conversation has a canvas answer: "Open canvas" after
   * the list (prototype `filesPanel`'s after-list).
   */
  openCanvas?: () => void;
  /** Absent where the items aren't in the transcript on screen: no Show in chat. */
  showInChat?: (place: ChatPlace) => void;
  /**
   * For an item found across the person's conversations (`FoundFiles`): show it in the conversation
   * it is in, which may not be the one on screen.
   */
  showInConversation?: (conversationId: string, place: ChatPlace) => void;
};

/** The conversation an item was found in, when it was found by name across every conversation. */
function foundIn(item: object): { id: string; title: string } | undefined {
  const { conversationId, conversationTitle } = item as {
    conversationId?: unknown;
    conversationTitle?: unknown;
  };
  return typeof conversationId === "string" &&
    typeof conversationTitle === "string"
    ? { id: conversationId, title: conversationTitle }
    : undefined;
}

/**
 * Files and artifacts found by their names across every conversation the person is in
 * (searchConversationFiles, or a Bot's `list_conversation_files` with `name`), newest first: the
 * panel's own rows, each saying the conversation it is in, and Show in chat taking the person there.
 */
export function FoundFiles({
  items,
  actions,
  className,
}: {
  items: readonly ConversationFileItem[];
  actions: FilesActions;
  className?: string;
}) {
  // Files the person sent and those Bots sent alike, with the artifacts, in the server's order.
  const rows = items.filter(
    (item): item is MadeItem =>
      (item.kind === "artifact" && item.artifact !== undefined) ||
      (item.kind === "file" && item.file !== undefined),
  );
  return (
    <div className={cn("flex flex-col", className)} data-slot="files-found">
      <FilesSection count={rows.length} title="In your conversations">
        {rows.map((item) => (
          <li key={`${item.kind}:${item.id}`}>
            <MadeRow actions={actions} item={item} />
          </li>
        ))}
      </FilesSection>
    </div>
  );
}

/** The header's Files and links button: where the server lists them, in every conversation. */
export const FILES_AND_LINKS = "Files and links";

/**
 * The list itself, for the panel beside the conversation, the phone's sheet and the popover over an
 * open artifact. Read when it opens; the conversation reads it again as a turn ends.
 */
export function FilesAndLinksList({
  conversationId,
  actions,
  compact = false,
}: {
  conversationId: string;
  actions: FilesActions;
  /** In a popover: no larger card for the newest artifact. */
  compact?: boolean;
}) {
  const query = useInfiniteQuery(conversationFilesQueryOptions(conversationId));
  const redesign = useRedesign();
  // The new design's rows after the list, whether it has anything in it or not.
  const after =
    redesign && !compact ? <FilesAfterList actions={actions} /> : null;
  if (query.isPending)
    return (
      <LoadingRows
        className="p-4"
        label="Loading this conversation's files and links"
        media="icon"
      />
    );
  if (query.isError && !query.data)
    return (
      <div className="flex flex-col items-start gap-3 p-4" role="alert">
        <p className="text-destructive text-sm">{failureSaid(query.error)}</p>
        <Button
          onClick={() => void query.refetch()}
          size="sm"
          variant="outline"
        >
          Try again
        </Button>
      </div>
    );
  const sections = filesSections(
    query.data.pages.flatMap((page) => page.items),
  );
  if (noFiles(sections) && !query.hasNextPage)
    return after ? (
      <div className="p-3" data-slot="files-and-links">
        <NoFilesYet />
        {after}
      </div>
    ) : (
      <NoFilesYet />
    );
  return (
    <FilesSections
      actions={actions}
      className={compact ? "p-1" : "p-3"}
      compact={compact}
      sections={sections}
    >
      {query.hasNextPage ? (
        <Button
          className="self-start"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
          size="sm"
          variant="ghost"
        >
          {query.isFetchingNextPage ? "Loading…" : "Show more"}
        </Button>
      ) : null}
      {after}
    </FilesSections>
  );
}

/**
 * A new subthread's draft, before its first send has made the conversation: nothing to list yet, in
 * the design's words, and the rows after the list (Attach a file puts it in the draft's box).
 */
export function DraftFilesAndLinks() {
  return (
    <div className="p-3" data-slot="files-and-links">
      <NoFilesYet />
      <FilesAfterList actions={DRAFT_ACTIONS} />
    </div>
  );
}

/** A draft lists nothing, so nothing in it opens or is shown. */
const DRAFT_ACTIONS: FilesActions = {
  openArtifact: () => {},
  openFile: () => {},
};

/**
 * THE ROWS AFTER THE LIST, in the new design (prototype `filesPanel`'s after-list): "Attach a file"
 * where the conversation's box takes one now (it opens that box's own file picker), "Open canvas"
 * where the conversation has a canvas answer, and "All artifacts", the person's Artifacts page.
 */
function FilesAfterList({ actions }: { actions: FilesActions }) {
  const takesFiles = useMessageBoxTakesFiles();
  return (
    <AfterList>
      {takesFiles ? (
        <PlanRowButton onClick={() => attachInMessageBox()}>
          <RowIcon icon={IconPlus} />
          <RowWords title="Attach a file" />
        </PlanRowButton>
      ) : null}
      {actions.openCanvas ? (
        <PlanRowButton onClick={actions.openCanvas}>
          <RowIcon icon={IconCanvas} />
          <RowWords title="Open canvas" />
          <RowChevron />
        </PlanRowButton>
      ) : null}
      <Link className="plan-row" to="/artifacts">
        <RowIcon icon={IconStack2} />
        <RowWords title="All artifacts" />
        <RowChevron />
      </Link>
    </AfterList>
  );
}

/** A conversation with nothing to list, said plainly. */
export function NoFilesYet() {
  const redesign = useRedesign();
  if (redesign)
    // The design's one quiet line (`empty(...)`), where the rows after it still offer a way on.
    return (
      <PlanEmpty>
        <span data-slot="files-empty">
          Files, links and artifacts from this conversation will appear here.
        </span>
      </PlanEmpty>
    );
  return (
    <Empty className="py-10" data-slot="files-empty">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <IconFiles />
        </EmptyMedia>
        <EmptyTitle>No files or links yet</EmptyTitle>
        <EmptyDescription>
          Files, artifacts and links from this conversation show here.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/**
 * The sections themselves, from the items however they were read: the panel's query, or a Bot's
 * `list_conversation_files` answer drawn in the chat.
 */
export function FilesSections({
  sections,
  actions,
  compact = false,
  className,
  children,
}: {
  sections: FilesSectionsData;
  actions: FilesActions;
  /** No larger card for the newest artifact. */
  compact?: boolean;
  className?: string;
  /** Under the sections: the panel's Show more. */
  children?: ReactNode;
}) {
  const [newest, ...rest] = sections.made;
  const lead = !compact && newest?.kind === "artifact" ? newest : undefined;
  // The new design's name for the section (`filesPanel`'s sets).
  const made = useRedesign()
    ? "Made in this conversation"
    : "Made in this chat";
  return (
    <div
      className={cn("flex flex-col gap-5", className)}
      data-slot="files-and-links"
    >
      {sections.made.length > 0 ? (
        <FilesSection count={sections.made.length} title={made}>
          {lead ? (
            <li>
              <LeadArtifact actions={actions} item={lead as ArtifactItem} />
            </li>
          ) : null}
          {(lead ? rest : sections.made).map((item) => (
            <li key={`${item.kind}:${item.id}`}>
              <MadeRow actions={actions} item={item} />
            </li>
          ))}
        </FilesSection>
      ) : null}
      {sections.uploads.length > 0 ? (
        <FilesSection count={sections.uploads.length} title="Uploads">
          {sections.uploads.map((item) => (
            <li key={item.id}>
              <FileRow actions={actions} item={item} />
            </li>
          ))}
        </FilesSection>
      ) : null}
      {sections.links.length > 0 ? (
        <FilesSection count={sections.links.length} title="Links">
          {sections.links.map((item) => (
            <li key={item.id}>
              <LinkRow actions={actions} item={item} />
            </li>
          ))}
        </FilesSection>
      ) : null}
      {sections.sources.length > 0 ? (
        <FilesSection count={sections.sources.length} title="Sites read">
          {sections.sources.map((item) => (
            <li key={item.id}>
              <SourceRow actions={actions} item={item} />
            </li>
          ))}
        </FilesSection>
      ) : null}
      {children}
    </div>
  );
}

/** A section: its name and how many, over its rows. */
function FilesSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3
        className="flex items-center gap-1.5 px-2 font-medium text-sm"
        id={id}
      >
        {title}
        <span className="font-normal text-muted-foreground text-xs">
          {count}
        </span>
      </h3>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/** The row's own press and its Show in chat, side by side: a button inside a button is no button. */
function Row({
  media,
  title,
  detail: said,
  open,
  place,
  actions,
  found,
  copy,
}: {
  /** A link's address: in the new design, Copy link beside it (`filePanel`'s `linkCopy`). */
  copy?: string;
  media: ReactNode;
  title: string;
  detail: string;
  /** The row's press: a button's handler, or a link's address (opened in a new tab). */
  open: (() => void) | { href: string };
  place: ChatPlace | null;
  actions: FilesActions;
  /** The conversation it was found in, said first and where Show in chat goes. */
  found?: { id: string; title: string };
}) {
  const detail = found ? `${found.title} · ${said}` : said;
  const redesign = useRedesign();
  const show = !place
    ? undefined
    : found
      ? actions.showInConversation &&
        (() => actions.showInConversation?.(found.id, place))
      : actions.showInChat && (() => actions.showInChat?.(place));
  const body = (
    <>
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-background text-muted-foreground ring-1 ring-border [&_svg:not([class*='size-'])]:size-4">
        {media}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-sm" title={title}>
          {title}
        </span>
        <span className="truncate text-muted-foreground text-xs">{detail}</span>
      </span>
    </>
  );
  const pressable =
    "flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring";
  return (
    <div className="group/row flex items-center gap-1" data-slot="files-row">
      {typeof open === "function" ? (
        <button className={pressable} onClick={open} type="button">
          {body}
        </button>
      ) : (
        <a
          className={pressable}
          href={open.href}
          rel="noopener noreferrer"
          target="_blank"
        >
          {body}
        </a>
      )}
      {copy && redesign ? <CopyLink title={title} url={copy} /> : null}
      {show ? <ShowInChat show={show} title={title} /> : null}
    </div>
  );
}

/** Copy link, as the design's copy does: "Copied", or how to copy it when the browser won't. */
function CopyLink({ title, url }: { title: string; url: string }) {
  return (
    <Button
      aria-label={`Copy link to ${title}`}
      className="shrink-0 text-muted-foreground hover:text-foreground"
      onClick={() => {
        navigator.clipboard.writeText(url).then(
          () => toast.add({ title: "Copied", type: "success" }),
          () =>
            toast.add({
              title: "Couldn't copy. Select the link to copy it.",
              type: "error",
            }),
        );
      }}
      size="icon-sm"
      title="Copy link"
      variant="ghost"
    >
      <IconCopy />
    </Button>
  );
}

/**
 * What the button is called in each design, written out whole: the new design's words (`'Show
 * '+name+' in conversation'`), and today's. The screen guide names it to a person, and its check reads
 * the words only where they are written whole.
 */
const SHOW_IN = {
  redesign: "Show in conversation",
  today: "Show in chat",
} as const;

function ShowInChat({ title, show }: { title: string; show: () => void }) {
  const said = SHOW_IN[useRedesign() ? "redesign" : "today"];
  return (
    <Button
      aria-label={said.replace(/^Show /, `Show ${title} `)}
      className="shrink-0 text-muted-foreground hover:text-foreground"
      onClick={show}
      size="icon-sm"
      title={said}
      variant="ghost"
    >
      <IconMessage />
    </Button>
  );
}

function placeOf(
  item: { messageId: string | null },
  mark: Omit<ChatPlace, "messageId">,
): ChatPlace {
  return { messageId: item.messageId, ...mark };
}

function MadeRow({ item, actions }: { item: MadeItem; actions: FilesActions }) {
  return item.kind === "artifact" ? (
    <ArtifactRow actions={actions} item={item as ArtifactItem} />
  ) : (
    <FileRow actions={actions} item={item as FileItem} />
  );
}

function ArtifactRow({
  item,
  actions,
}: {
  item: ArtifactItem;
  actions: FilesActions;
}) {
  const { artifact } = item;
  return (
    <Row
      actions={actions}
      detail={`${kindName(artifact.kind)} · ${relativeTimeShort(item.createdAt)}`}
      found={foundIn(item)}
      media={<KindIcon kind={artifact.kind} />}
      open={() => actions.openArtifact(artifact.artifactId)}
      place={placeOf(item, { artifactId: artifact.artifactId })}
      title={artifact.title || item.title}
    />
  );
}

/** The newest artifact, larger, with a glimpse of it, as Claude leads its Outputs. */
function LeadArtifact({
  item,
  actions,
}: {
  item: ArtifactItem;
  actions: FilesActions;
}) {
  const { artifact } = item;
  const title = artifact.title || item.title;
  return (
    <Card
      className="mb-1 gap-0 overflow-hidden p-0"
      data-slot="files-lead-artifact"
    >
      {/* The glimpse opens it too, for the pointer; the row under it is the control. */}
      <div
        aria-hidden
        className="cursor-pointer border-border border-b"
        onClick={() => actions.openArtifact(artifact.artifactId)}
      >
        <ArtifactGlimpse
          artifactId={artifact.artifactId}
          className="h-28"
          kind={artifact.kind}
          title={title}
        />
      </div>
      <div className="p-1">
        <ArtifactRow actions={actions} item={item} />
      </div>
    </Card>
  );
}

function FileRow({ item, actions }: { item: FileItem; actions: FilesActions }) {
  const { file } = item;
  return (
    <Row
      actions={actions}
      detail={`${kindLabel(file.mimeType, file.name)} · ${fileSize(file.sizeBytes)} · ${relativeTimeShort(item.createdAt)}`}
      found={foundIn(item)}
      media={<FileTypeIcon mimeType={file.mimeType} />}
      open={() =>
        actions.openFile(
          viewedFileOf(file),
          placeOf(item, { attachmentId: file.attachmentId }),
        )
      }
      place={placeOf(item, { attachmentId: file.attachmentId })}
      title={file.name || item.title}
    />
  );
}

function LinkRow({ item, actions }: { item: LinkItem; actions: FilesActions }) {
  const { link } = item;
  const href = openableUrl(link.url);
  if (href === null) return null;
  const said = link.count > 1 ? ` · ${link.count} times` : "";
  return (
    <Row
      actions={actions}
      detail={`${link.host}${said} · ${relativeTimeShort(link.lastSeenAt)}`}
      copy={link.url}
      media={<IconLink />}
      open={{ href }}
      place={placeOf(item, { url: link.url })}
      title={item.title || link.url}
    />
  );
}

/** A site the Bots read, with its page count; opened, its pages, as Claude's Web search lists them. */
function SourceRow({
  item,
  actions,
}: {
  item: SourceItem;
  actions: FilesActions;
}) {
  const { source } = item;
  const [open, setOpen] = useState(false);
  const pages = `${source.pageCount} ${source.pageCount === 1 ? "page" : "pages"}`;
  return (
    <Collapsible onOpenChange={setOpen} open={open}>
      <CollapsibleTrigger
        className="flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring"
        data-slot="files-row"
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-background text-muted-foreground ring-1 ring-border">
          <IconWorld className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-sm" title={source.host}>
            {source.host}
          </span>
          <span className="truncate text-muted-foreground text-xs">
            {pages} · {relativeTimeShort(item.createdAt)}
          </span>
        </span>
        <IconChevronRight
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="ml-6 flex flex-col border-border border-l pl-2">
          {source.pages.map((page) => (
            <li key={`${page.url}:${page.readAt}`}>
              <SourcePageRow actions={actions} page={page} />
            </li>
          ))}
          {source.pageCount > source.pages.length ? (
            <li className="px-2 py-1.5 text-muted-foreground text-xs">
              And {source.pageCount - source.pages.length} more
            </li>
          ) : null}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function SourcePageRow({
  page,
  actions,
}: {
  page: ConversationFileSourcePage;
  actions: FilesActions;
}) {
  const href = openableUrl(page.url);
  if (href === null) return null;
  /*
   * Under its title, where on the site the page is, unless it is the site's home page, which the
   * site's row above already names. A page the search or fetch gave no title goes by that place,
   * said once: its path, or the site itself for its home page.
   */
  let path = page.url;
  let site = page.url;
  try {
    const parsed = new URL(page.url);
    path = `${parsed.pathname}${parsed.search}`;
    site = parsed.host.replace(/^www\./, "");
  } catch {
    // The address as the server kept it.
  }
  const home = path === "/" || path === "";
  const title = page.title || (home ? site : path);
  return (
    <div className="flex items-center gap-1" data-slot="files-row">
      <a
        className="flex min-w-0 flex-1 flex-col rounded-md px-2 py-1.5 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring"
        href={href}
        rel="noopener noreferrer"
        target="_blank"
      >
        <span className="truncate text-sm" title={title}>
          {title}
        </span>
        {page.title && !home ? (
          <span className="truncate text-muted-foreground text-xs">{path}</span>
        ) : null}
      </a>
      {page.messageId && actions.showInChat ? (
        <ShowInChat
          show={() =>
            actions.showInChat?.({ messageId: page.messageId, url: page.url })
          }
          title={title}
        />
      ) : null}
    </div>
  );
}

/**
 * The header's button, beside the conversation's other buttons. Offered only where the server lists
 * a conversation's files (`deployment.conversationFiles`).
 *
 * With nothing else beside the conversation it opens the list as a panel there, as Claude's Activity
 * panel does (`open`, `onOpenChange`, the caller's). With an artifact or the canvas already beside
 * it (`overPanel`), the list drops down from the button instead, as Claude's does over its side
 * panel, and what is opened from it is opened by the caller (`actions`).
 */
export function FilesAndLinksButton({
  conversationId,
  open,
  onOpenChange,
  overPanel,
  actions,
}: {
  conversationId: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  overPanel: boolean;
  /** What opens an artifact and shows an item in the chat; a file opens in the viewer here. */
  actions: Omit<FilesActions, "openFile">;
}) {
  const offered = useOffersConversationFiles();
  const [dropped, setDropped] = useState(false);
  const [viewing, setViewing] = useState<ViewedFile | null>(null);
  if (!offered || conversationId === undefined) return null;
  const icon = <IconFiles className="size-4.5" />;
  if (!overPanel)
    return (
      <Button
        aria-expanded={open}
        aria-label={FILES_AND_LINKS}
        className={open ? "bg-foreground/5" : undefined}
        onClick={() => onOpenChange(!open)}
        size="icon"
        title={FILES_AND_LINKS}
        variant="ghost"
      >
        {icon}
      </Button>
    );
  // Each press closes the list first, so what it opens is in view.
  const closing: FilesActions = {
    openArtifact: (id) => {
      setDropped(false);
      actions.openArtifact(id);
    },
    openFile: (file) => {
      setDropped(false);
      setViewing(file);
    },
    showInChat: (place) => {
      setDropped(false);
      actions.showInChat?.(place);
    },
  };
  return (
    <>
      <Popover onOpenChange={setDropped} open={dropped}>
        <PopoverTrigger
          render={
            <Button
              aria-label={FILES_AND_LINKS}
              className={dropped ? "bg-foreground/5" : undefined}
              size="icon"
              title={FILES_AND_LINKS}
              variant="ghost"
            />
          }
        >
          {icon}
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="max-h-[min(36rem,calc(100dvh-6rem))] w-80 overflow-y-auto"
        >
          <PopoverTitle className="px-2 pt-1">{FILES_AND_LINKS}</PopoverTitle>
          <FilesAndLinksList
            actions={closing}
            compact
            conversationId={conversationId}
          />
        </PopoverContent>
      </Popover>
      {viewing ? (
        <FileViewer
          file={viewing}
          onOpenChange={(next) => {
            if (!next) setViewing(null);
          }}
          open
        />
      ) : null}
    </>
  );
}

/**
 * The list as the panel beside the conversation holds it (or a phone's sheet), with the file viewer
 * a file in it opens.
 */
export function FilesAndLinksPanel({
  conversationId,
  actions,
}: {
  conversationId: string;
  actions: Omit<FilesActions, "openFile">;
}) {
  const [viewing, setViewing] = useState<ViewedFile | null>(null);
  return (
    <>
      <FilesAndLinksList
        actions={{ ...actions, openFile: setViewing }}
        conversationId={conversationId}
      />
      {viewing ? (
        <FileViewer
          file={viewing}
          onOpenChange={(next) => {
            if (!next) setViewing(null);
          }}
          open
        />
      ) : null}
    </>
  );
}
