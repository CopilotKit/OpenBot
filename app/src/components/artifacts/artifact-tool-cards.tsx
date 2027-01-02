import type {
  ArtifactAccessAsked,
  ArtifactAccessRequestEntry,
  ArtifactBuildWarning,
  ArtifactCopiedFrom,
  ArtifactDeleted,
  ArtifactExportedFile,
  ArtifactRef,
  ArtifactShareEntry,
  ArtifactVersionEntry,
} from "@openbot/shared/artifacts/tools";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import {
  cutOffSentence,
  useCutOffWord,
} from "@/components/channels/cut-off-word";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { ToolLine } from "@/components/channels/tool-line";
import {
  type Icon,
  IconAlertTriangle,
  IconArrowRight,
  IconArrowUpRight,
  IconBan,
  IconBuilding,
  IconChevronDown,
  IconCopy,
  IconFolders,
  IconHistory,
  IconLock,
  IconLockAccess,
  IconMail,
  IconPinFilled,
  IconPinnedOff,
  IconRefresh,
  IconSend,
  IconTrash,
  IconUser,
  IconUsersGroup,
  IconWorld,
  IconX,
} from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { copyText } from "@/components/settings/linked-accounts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { statusWash } from "@/components/ui/status-tint";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  noteArtifactCopied,
  noteArtifactDeleted,
  noteArtifactPinned,
  noteArtifactRenamed,
} from "@/lib/artifacts/live";
import {
  type ArtifactNoticeTone,
  type ArtifactToolView,
  warningMessage,
  warningPlace,
} from "@/lib/artifacts/tool-view";
import { kindName } from "@/lib/artifacts/words";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { CUT_OFF_SENTENCE } from "@/lib/plugins/tool-result";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { ArtifactCard } from "./artifact-card";
import { KindIcon } from "./kind-icon";

/*
 * The cards an artifact tool call draws in the conversation: the artifact itself for a write or a
 * read (`ArtifactCard`), the artifacts a search found, an artifact's versions, who can open it after
 * a share, and the file an export made. Each is drawn from the call's stored answer alone, so a
 * conversation opened again draws what the turn drew.
 *
 * Built for the chat column: one card the width of the column, up to a comfortable reading width,
 * with rows stacked inside it. The same frame, corners and header as the artifact's own card, so
 * every artifact card in a conversation reads as one family.
 */

/** How many rows a list or a history shows before "Show more". */
const ROWS_SHOWN = 5;

/** Opens an artifact in the panel beside the conversation, as the artifact's own card does. */
export function useOpenArtifact(): (id: string, version?: number) => void {
  const navigate = useNavigate();
  return (id, version) =>
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        artifact: id,
        artifactVersion: version,
        settings: undefined,
        watch: undefined,
        details: undefined,
      }),
    } as never);
}

/** The frame every one of these cards shares with the artifact's own card. */
function ArtifactFrame({
  slot,
  label,
  children,
}: {
  slot: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <Card
      aria-label={label}
      className="my-2 w-full max-w-md overflow-hidden rounded-xl"
      data-slot={slot}
      role="region"
    >
      {children}
    </Card>
  );
}

/** The card's header: the artifact's kind on a tile, what the card is about, and one action. */
function ArtifactHeader({
  icon,
  title,
  subtitle,
  action,
}: {
  icon: ReactNode;
  title: string;
  subtitle: ReactNode;
  action?: ReactNode;
}) {
  return (
    // Lined up with the rows under it: the same 16px in, and the same 32px tile as an `Item`'s icon.
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-background text-muted-foreground ring-1 ring-border">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-sm" title={title}>
          {title}
        </p>
        <p className="truncate text-muted-foreground text-xs">{subtitle}</p>
      </div>
      {action}
    </div>
  );
}

function OpenButton({ title, onOpen }: { title: string; onOpen: () => void }) {
  return (
    <Button
      aria-label={`Open ${title}`}
      onClick={onOpen}
      size="sm"
      variant="outline"
    >
      Open
      <IconArrowUpRight data-icon="inline-end" />
    </Button>
  );
}

/** A small label beside a row: Current, Viewer, Editor. */
function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-muted/40 px-2 py-0.5 font-normal text-muted-foreground text-xs">
      {children}
    </span>
  );
}

/** Rows in a card, divided by hairlines, the first few shown and the rest a press away. */
function Rows<T>({
  rows,
  label,
  more,
  children,
}: {
  rows: readonly T[];
  label: string;
  /** What the button says for the rest: "Show 4 more versions". */
  more: (hidden: number) => string;
  children: (row: T) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, ROWS_SHOWN);
  const hidden = rows.length - shown.length;
  return (
    <>
      {/* Squared-off rows and dividers 16px short of each edge, as `PageRows` draws them. */}
      <ul
        aria-label={label}
        className="border-border border-t [&_[data-slot=item]]:rounded-none [&_[data-slot=separator][data-orientation=horizontal]]:mx-4 [&_[data-slot=separator][data-orientation=horizontal]]:w-auto"
      >
        {shown.map((row, index) => (
          // Rows are drawn from a stored answer that never reorders, so the index names a row.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <Fragment key={index}>
            {index > 0 ? <Separator /> : null}
            <li>{children(row)}</li>
          </Fragment>
        ))}
      </ul>
      {hidden > 0 ? (
        <div className="border-border border-t p-1.5">
          <Button
            className="w-full"
            onClick={() => setAll(true)}
            size="sm"
            variant="ghost"
          >
            {more(hidden)}
            <IconChevronDown data-icon="inline-end" />
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * A row that opens something: the whole row is the button, childless as `Item`'s `render` must be.
 * Its look goes on the row (`OPENS`), where the classes are merged.
 */
function rowButton(label: string, onClick: () => void) {
  return <button aria-label={label} onClick={onClick} type="button" />;
}

const OPENS =
  "cursor-pointer text-left hover:bg-muted focus-visible:bg-muted focus-visible:ring-0";

/* ---------------------------------------------------------------------------------------------- */

/** The artifacts a search found, each a way in. */
export function ArtifactListCard({
  artifacts,
  search,
  bot,
  kind,
}: {
  artifacts: ArtifactRef[];
  search?: string | undefined;
  /** The Bot the list was narrowed to, by name or id: its artifacts, made with the person. */
  bot?: string | undefined;
  /** The kind it was narrowed to. */
  kind?: string | undefined;
}) {
  const open = useOpenArtifact();
  const bots = useQuery(agentListQueryOptions()).data;
  // A Bot named by its id is said by its name.
  const botName = bot
    ? (bots?.find((one) => one.id === bot)?.name ?? bot)
    : undefined;
  const count =
    artifacts.length === 1 ? "1 artifact" : `${artifacts.length} artifacts`;
  const subtitle = search
    ? artifacts.length === 0
      ? `None match “${search}”`
      : `${count} match “${search}”`
    : artifacts.length === 0
      ? "None yet"
      : count;
  const kindShown = kind ? kindName(kind) : undefined;
  return (
    <ArtifactFrame label="Artifacts found" slot="artifact-list">
      <ArtifactHeader
        icon={<IconFolders className="size-4" />}
        subtitle={subtitle}
        title={botName ? `Artifacts made with ${botName}` : "Artifacts"}
      />
      {kindShown ? (
        <ul
          aria-label="Narrowed to"
          className="flex flex-wrap gap-1.5 px-3 pb-2"
          data-filters=""
        >
          <li
            className="inline-flex h-6 items-center rounded-full bg-muted px-2.5 font-medium text-foreground text-xs"
            data-filter="kind"
            data-value={kind}
          >
            {kindShown}
          </li>
        </ul>
      ) : null}
      {artifacts.length > 0 ? (
        <Rows
          label="Artifacts"
          more={(hidden) => `Show ${hidden} more`}
          rows={artifacts}
        >
          {(artifact) => (
            <Item
              className={OPENS}
              render={rowButton(
                `Open ${artifact.title}, version ${artifact.version}`,
                () => open(artifact.id),
              )}
              size="sm"
            >
              <ItemMedia variant="icon">
                <KindIcon kind={artifact.kind} />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>
                  <span className="truncate">{artifact.title}</span>
                </ItemTitle>
                <ItemDescription>
                  {kindName(artifact.kind)} · v{artifact.version}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconArrowUpRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          )}
        </Rows>
      ) : null}
    </ArtifactFrame>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/**
 * Who made a version, as a person reads it: "You", "Researcher for you", "Researcher for Dana",
 * "Researcher, connected". The answer names people; the signed-in person is "you".
 */
export function versionAuthor(
  author: ArtifactVersionEntry["author"],
  me: { name?: string | null; email?: string } | null | undefined,
): string {
  const mine = (who: string | null | undefined) =>
    Boolean(who) && (who === me?.name || who === me?.email);
  const name = author.name?.trim() || null;
  switch (author.kind) {
    case "person":
      return mine(name) ? "You" : (name ?? "Someone");
    case "bot": {
      const bot = name ?? "A Bot";
      const person = author.onBehalfOf?.trim();
      if (!person) return bot;
      return `${bot} for ${mine(person) ? "you" : person}`;
    }
    case "connected-bot":
      return `${name ?? "A Bot"}, connected`;
    default:
      return name ?? "Someone";
  }
}

/** An artifact's versions, newest first: who made each, what changed and when. */
export function ArtifactVersionsCard({
  artifact,
  versions,
}: {
  artifact: ArtifactRef;
  versions: ArtifactVersionEntry[];
}) {
  const open = useOpenArtifact();
  const me = useQuery(currentUserQueryOptions()).data;
  const newestFirst = [...versions].sort((a, b) => b.version - a.version);
  const count =
    versions.length === 1 ? "1 version" : `${versions.length} versions`;
  return (
    <ArtifactFrame
      label={`Versions of ${artifact.title}`}
      slot="artifact-versions"
    >
      <ArtifactHeader
        action={
          <OpenButton onOpen={() => open(artifact.id)} title={artifact.title} />
        }
        icon={<KindIcon className="size-4" kind={artifact.kind} />}
        subtitle={
          <>
            <IconHistory
              aria-hidden
              className="mr-1 inline size-3.5 align-[-2px]"
            />
            {count}
          </>
        }
        title={artifact.title}
      />
      <Rows
        label="Versions"
        more={(hidden) =>
          `Show ${hidden} more ${hidden === 1 ? "version" : "versions"}`
        }
        rows={newestFirst}
      >
        {(version) => {
          const author = versionAuthor(version.author, me);
          const when = relativeTime(version.createdAt);
          const details = [
            version.note,
            version.restoredFrom
              ? `Restored from v${version.restoredFrom}`
              : null,
            when,
          ].filter(Boolean);
          return (
            <Item
              className={OPENS}
              data-current={version.current || undefined}
              render={rowButton(
                `Open version ${version.version}, by ${author}, ${when}`,
                () => open(artifact.id, version.version),
              )}
              size="sm"
            >
              <ItemMedia
                className="font-medium text-foreground text-xs"
                variant="icon"
              >
                v{version.version}
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>
                  <span className="truncate">{author}</span>
                  {version.current ? <Chip>Current</Chip> : null}
                </ItemTitle>
                <ItemDescription className="line-clamp-none break-words">
                  {details.join(" · ")}
                </ItemDescription>
              </ItemContent>
            </Item>
          );
        }}
      </Rows>
    </ArtifactFrame>
  );
}

/* ---------------------------------------------------------------------------------------------- */

const AUDIENCE: Record<
  string,
  { icon: Icon; title: string; description: string }
> = {
  private: {
    icon: IconLock,
    title: "Only you",
    description: "Nobody else can open it unless it's shared with them.",
  },
  organization: {
    icon: IconBuilding,
    title: "Your organization",
    description: "Everyone in the organization can open it.",
  },
  public: {
    icon: IconWorld,
    title: "Anyone with the link",
    description: "Anyone who has the link can open it, without signing in.",
  },
};

const PERSON: Record<
  ArtifactShareEntry["kind"],
  { icon: Icon; description?: string }
> = {
  member: { icon: IconUser },
  team: { icon: IconUsersGroup, description: "Team" },
  invited: { icon: IconMail, description: "Invited by email" },
};

const ROLE: Record<ArtifactShareEntry["role"], string> = {
  viewer: "Viewer",
  editor: "Editor",
};

/** Who can open an artifact now that a share has changed it. */
export function ArtifactShareCard({
  artifact,
  shared,
}: {
  artifact: ArtifactRef;
  shared: { visibility: string; people: ArtifactShareEntry[] };
}) {
  const open = useOpenArtifact();
  const [copied, setCopied] = useState<boolean | null>(null);
  const audience = AUDIENCE[shared.visibility] ?? AUDIENCE.private;
  const Audience = audience.icon;
  return (
    <ArtifactFrame
      label={`Who can open ${artifact.title}`}
      slot="artifact-share"
    >
      <ArtifactHeader
        action={
          <OpenButton onOpen={() => open(artifact.id)} title={artifact.title} />
        }
        icon={<KindIcon className="size-4" kind={artifact.kind} />}
        subtitle="Who can open it now"
        title={artifact.title}
      />
      <div className="border-border border-t">
        <Item size="sm">
          <ItemMedia variant="icon">
            <Audience />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>{audience.title}</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {audience.description}
            </ItemDescription>
          </ItemContent>
          {shared.visibility === "public" ? (
            <ItemActions>
              <Button
                aria-label={`Copy the link to ${artifact.title}`}
                onClick={async () =>
                  setCopied(await copyText(artifact.url, navigator.clipboard))
                }
                size="sm"
                variant="outline"
              >
                {copied ? "Copied" : "Copy link"}
              </Button>
            </ItemActions>
          ) : null}
        </Item>
        {copied === false ? (
          <p className="px-4 pb-3 text-destructive text-xs" role="alert">
            Couldn't copy the link. Open the artifact and copy it there.
          </p>
        ) : null}
      </div>
      {shared.people.length > 0 ? (
        <Rows
          label="People and teams"
          more={(hidden) => `Show ${hidden} more`}
          rows={shared.people}
        >
          {(person) => {
            const kind = PERSON[person.kind];
            const Icon = kind.icon;
            return (
              <Item size="sm">
                <ItemMedia variant="icon">
                  <Icon />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle>
                    <span className="truncate">{person.who}</span>
                  </ItemTitle>
                  {kind.description ? (
                    <ItemDescription>{kind.description}</ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>
                  <Chip>{ROLE[person.role]}</Chip>
                </ItemActions>
              </Item>
            );
          }}
        </Rows>
      ) : null}
    </ArtifactFrame>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/**
 * An artifact renamed: the artifact under its new name, and the name it had struck through beside
 * the new one. Pinned to the answer, so a conversation opened again says what this turn did; the
 * artifact's other cards and an open viewer read the new name at once (`noteArtifactRenamed`).
 */
export function ArtifactRenameCard({
  artifact,
  from,
}: {
  artifact: ArtifactRef;
  from: string;
}) {
  const open = useOpenArtifact();
  useEffect(() => {
    noteArtifactRenamed(queryClient, {
      artifactId: artifact.id,
      title: artifact.title,
    });
  }, [artifact.id, artifact.title]);
  return (
    <ArtifactFrame
      label={`Renamed ${from} to ${artifact.title}`}
      slot="artifact-rename"
    >
      <ArtifactHeader
        action={
          <OpenButton onOpen={() => open(artifact.id)} title={artifact.title} />
        }
        icon={<KindIcon className="size-4" kind={artifact.kind} />}
        subtitle={`${kindName(artifact.kind)} · v${artifact.version} · Renamed`}
        title={artifact.title}
      />
      {/* Wraps onto two lines in a phone's column rather than cutting either name off. */}
      <p
        className="flex flex-wrap items-center gap-x-2 gap-y-1 border-border border-t px-4 py-3 text-sm"
        data-slot="artifact-rename-names"
      >
        <span className="sr-only">Renamed from </span>
        <del
          className="min-w-0 break-words text-muted-foreground decoration-muted-foreground/70"
          data-slot="artifact-rename-from"
        >
          {from}
        </del>
        <IconArrowRight
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <span className="sr-only"> to </span>
        <ins
          className="min-w-0 break-words font-medium no-underline"
          data-slot="artifact-rename-to"
        >
          {artifact.title}
        </ins>
      </p>
    </ArtifactFrame>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/**
 * An artifact pinned or unpinned for the person, in the Artifacts page's own words and icons: the
 * filled pin its lists mark a pinned artifact with, and the crossed-out pin its Unpin uses. Pinned to
 * the answer, so a conversation opened again says what this turn did; an open viewer and the
 * Artifacts page read the change at once (`noteArtifactPinned`).
 */
export function ArtifactPinCard({
  artifact,
  pinned,
}: {
  artifact: ArtifactRef;
  pinned: boolean;
}) {
  const open = useOpenArtifact();
  useEffect(() => {
    noteArtifactPinned(queryClient, { artifactId: artifact.id, pinned });
  }, [artifact.id, pinned]);
  const Pin = pinned ? IconPinFilled : IconPinnedOff;
  return (
    <ArtifactFrame
      label={`${pinned ? "Pinned" : "Unpinned"} ${artifact.title}`}
      slot="artifact-pin"
    >
      <ArtifactHeader
        action={
          <OpenButton onOpen={() => open(artifact.id)} title={artifact.title} />
        }
        icon={<KindIcon className="size-4" kind={artifact.kind} />}
        subtitle={`${kindName(artifact.kind)} · v${artifact.version}`}
        title={artifact.title}
      />
      <div className="border-border border-t" data-pinned={pinned}>
        <Item size="sm">
          <ItemMedia variant="icon">
            <Pin aria-hidden />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>{pinned ? "Pinned for you" : "Unpinned"}</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {pinned
                ? "It's under Pinned on the Artifacts page. Only you see your pins."
                : "It's no longer under Pinned on the Artifacts page."}
            </ItemDescription>
          </ItemContent>
        </Item>
      </div>
    </ArtifactFrame>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/**
 * An artifact deleted for everyone, in the words of the artifact's own Delete. There is nothing left to
 * open, so the card names what it was and what went with it. The Artifacts page and every list drop it
 * at once (`noteArtifactDeleted`).
 */
export function ArtifactDeletedCard({ deleted }: { deleted: ArtifactDeleted }) {
  useEffect(() => {
    noteArtifactDeleted(queryClient, { artifactId: deleted.id });
  }, [deleted.id]);
  return (
    <ArtifactFrame label={`Deleted ${deleted.title}`} slot="artifact-deleted">
      <ArtifactHeader
        icon={<KindIcon className="size-4" kind={deleted.kind} />}
        subtitle={`${kindName(deleted.kind)} · Deleted`}
        title={deleted.title}
      />
      <div className="border-border border-t">
        <Item size="sm">
          <ItemMedia className="text-destructive" variant="icon">
            <IconTrash aria-hidden />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>Deleted for everyone</ItemTitle>
            <ItemDescription className="line-clamp-none">
              Every version, its comments and its link are gone for everyone it
              was shared with.
            </ItemDescription>
          </ItemContent>
        </Item>
      </div>
    </ArtifactFrame>
  );
}

/**
 * A private copy of an artifact, as the artifact's own Duplicate makes it: the copy, a way into it, and
 * what it was copied from.
 */
export function ArtifactDuplicateCard({
  artifact,
  from,
}: {
  artifact: ArtifactRef;
  from: ArtifactCopiedFrom;
}) {
  const open = useOpenArtifact();
  useEffect(() => {
    noteArtifactCopied(queryClient, { artifactId: artifact.id });
  }, [artifact.id]);
  return (
    <ArtifactFrame
      label={`Copied ${from.title} to ${artifact.title}`}
      slot="artifact-duplicate"
    >
      <ArtifactHeader
        action={
          <OpenButton onOpen={() => open(artifact.id)} title={artifact.title} />
        }
        icon={<KindIcon className="size-4" kind={artifact.kind} />}
        subtitle={`${kindName(artifact.kind)} · v${artifact.version} · Private copy`}
        title={artifact.title}
      />
      <div className="border-border border-t">
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconCopy aria-hidden />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="w-auto [overflow-wrap:anywhere]">
              Copied from “{from.title}”
            </ItemTitle>
            <ItemDescription className="line-clamp-none">
              From version {from.version}. Only you can open the copy until you
              share it.
            </ItemDescription>
          </ItemContent>
        </Item>
      </div>
    </ArtifactFrame>
  );
}

/** "an editor" or "a viewer", as the Share dialog says what someone asks to be. */
function asksToBe(role: ArtifactAccessRequestEntry["role"]): string {
  return role === "editor" ? "an editor" : "a viewer";
}

/**
 * Access asked for, as the person's own request reads to its owner. Asking reveals nothing about an
 * artifact the person can't open, so the card names it and its owner only where the answer does.
 */
export function ArtifactAccessAskedCard({
  requested,
}: {
  requested: ArtifactAccessAsked;
}) {
  const owner = requested.owner ?? "Its owner";
  return (
    <ArtifactFrame
      label={
        requested.title
          ? `Asked for access to ${requested.title}`
          : "Asked for access"
      }
      slot="artifact-access-asked"
    >
      <ArtifactHeader
        icon={<IconLockAccess className="size-4" />}
        subtitle={
          requested.owner ? `Owned by ${requested.owner}` : "Access requested"
        }
        title={requested.title ?? "An artifact"}
      />
      <div className="border-border border-t">
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconSend aria-hidden />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>Asked to be {asksToBe(requested.role)}</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {owner} sees your request when they open Share on it. You can open
              it once they share it with you.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Chip>{ROLE[requested.role]}</Chip>
          </ItemActions>
        </Item>
      </div>
    </ArtifactFrame>
  );
}

/** One request for access as the Share dialog draws it: who, and what they ask to be, in their words. */
function RequestRow({
  request,
  after,
}: {
  request: ArtifactAccessRequestEntry;
  after?: ReactNode;
}) {
  const asks = `Asks to be ${asksToBe(request.role)}`;
  return (
    <Item size="sm">
      <ItemMedia>
        <PersonAvatar
          person={{ name: request.who, email: request.email, image: null }}
        />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto [overflow-wrap:anywhere]">
          {request.who}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {request.message ? `${asks}: "${request.message}"` : `${asks}.`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>{after ?? <Chip>{ROLE[request.role]}</Chip>}</ItemActions>
    </Item>
  );
}

/** Who is asking for access to an artifact the person can share, as its Share dialog lists them. */
export function ArtifactRequestsCard({
  artifact,
  requests,
}: {
  artifact: ArtifactRef;
  requests: ArtifactAccessRequestEntry[];
}) {
  const open = useOpenArtifact();
  return (
    <ArtifactFrame
      label={`Asking for access to ${artifact.title}`}
      slot="artifact-requests"
    >
      <ArtifactHeader
        action={
          <OpenButton onOpen={() => open(artifact.id)} title={artifact.title} />
        }
        icon={<KindIcon className="size-4" kind={artifact.kind} />}
        subtitle={
          requests.length === 0
            ? "Nobody is asking for access"
            : `${requests.length} asking for access`
        }
        title={artifact.title}
      />
      {requests.length > 0 ? (
        <Rows
          label="Asking for access"
          more={(hidden) => `Show ${hidden} more`}
          rows={requests}
        >
          {(request) => <RequestRow request={request} />}
        </Rows>
      ) : null}
    </ArtifactFrame>
  );
}

/** A request for access turned down, as the Share dialog's Turn down does: the person isn't told. */
export function ArtifactRequestDeclinedCard({
  artifact,
  request,
}: {
  artifact: ArtifactRef;
  request: ArtifactAccessRequestEntry;
}) {
  const open = useOpenArtifact();
  return (
    <ArtifactFrame
      label={`Turned down ${request.who}'s request for ${artifact.title}`}
      slot="artifact-request-declined"
    >
      <ArtifactHeader
        action={
          <OpenButton onOpen={() => open(artifact.id)} title={artifact.title} />
        }
        icon={<KindIcon className="size-4" kind={artifact.kind} />}
        subtitle="Request turned down. They aren't told."
        title={artifact.title}
      />
      <div className="border-border border-t">
        <RequestRow after={<Chip>Turned down</Chip>} request={request} />
      </div>
    </ArtifactFrame>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/** How many build warnings show before "Show more". */
const WARNINGS_SHOWN = 3;

/**
 * What a page's build warned about, inside the artifact's card: the page is saved and works, and
 * each warning is a likely mistake the Bot is told to fix. Each names its place in the page's own
 * file, then what is wrong, in the warning tone the app uses for something worth a look.
 */
export function ArtifactBuildWarnings({
  warnings,
}: {
  warnings: ArtifactBuildWarning[];
}) {
  const [all, setAll] = useState(false);
  const shown = all ? warnings : warnings.slice(0, WARNINGS_SHOWN);
  const hidden = warnings.length - shown.length;
  const count =
    warnings.length === 1 ? "1 warning" : `${warnings.length} warnings`;
  return (
    <section
      aria-label={`Built with ${count}`}
      className={cn("border-warning/30 border-t px-4 py-3", statusWash.warning)}
      data-slot="artifact-build-warnings"
    >
      <p className="flex items-center gap-1.5 font-medium text-warning text-xs">
        <IconAlertTriangle aria-hidden className="size-3.5 shrink-0" />
        Built with {count}
      </p>
      <ul className="mt-2 flex flex-col gap-2">
        {shown.map((warning, index) => {
          const place = warningPlace(warning);
          return (
            // Drawn from a stored answer that never reorders, so the index names a warning.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <li className="min-w-0" key={index}>
              {place ? (
                <code className="block break-all font-mono text-muted-foreground text-xs">
                  {place}
                </code>
              ) : null}
              <p className="break-words text-foreground text-xs">
                {warningMessage(warning)}
              </p>
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? (
        <Button
          className="mt-2 -ml-2"
          onClick={() => setAll(true)}
          size="sm"
          variant="ghost"
        >
          Show {hidden} more
          <IconChevronDown data-icon="inline-end" />
        </Button>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/** The file an export made, as every file a Bot sends is drawn, with the artifact it came from. */
export function ArtifactExportCard({
  artifact,
  file,
}: {
  artifact: ArtifactRef;
  file: ArtifactExportedFile;
}) {
  const open = useOpenArtifact();
  return (
    <div className="my-2 w-full max-w-sm" data-slot="artifact-export">
      <button
        className="flex max-w-full cursor-pointer items-center gap-1.5 rounded-md text-left text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={() => open(artifact.id, artifact.version)}
        type="button"
      >
        <KindIcon className="size-3.5 shrink-0" kind={artifact.kind} />
        <span className="truncate">
          From “{artifact.title}”, v{artifact.version}
        </span>
      </button>
      <SentFileCard file={file} />
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------- */

/*
 * The colors mean what they mean everywhere: muted for what is ordinary (the Bot reads it again; the
 * person said no), warning for what did not work, destructive for what was not allowed.
 */
const NOTICE: Record<ArtifactNoticeTone, { icon: Icon; tone: string }> = {
  reread: { icon: IconRefresh, tone: "text-muted-foreground" },
  declined: { icon: IconX, tone: "text-muted-foreground" },
  failed: { icon: IconAlertTriangle, tone: "text-warning" },
  blocked: { icon: IconBan, tone: "text-destructive" },
};

/**
 * Nothing changed, in one sentence. A line like the step lines around it, but the sentence wraps:
 * it is the whole message, and cut off in a phone's column it says nothing.
 */
export function ArtifactNotice({
  tone,
  sentence,
}: {
  tone: ArtifactNoticeTone;
  sentence: string;
}) {
  const { icon: Icon, tone: color } = NOTICE[tone];
  return (
    <p
      className={cn("my-1.5 flex min-w-0 items-start gap-1.5 text-sm", color)}
      data-slot="artifact-notice"
      data-tone={tone}
      role={tone === "reread" || tone === "declined" ? "status" : "note"}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">{sentence}</span>
    </p>
  );
}

/** One artifact tool call, as the conversation draws it. */
export function ArtifactToolCard({ view }: { view: ArtifactToolView }) {
  // A cut-off call says what happened to it: the person's Stop, or a cut-off nobody chose.
  const cutOffWord = useCutOffWord();
  switch (view.view) {
    case "running":
      return <ToolLine detail={view.detail} label={view.label} running />;
    case "interrupted":
      return (
        <ToolLine attempted={view.attempted} interrupted label={view.label}>
          {view.why ? (
            <p className="text-muted-foreground">
              {view.why === CUT_OFF_SENTENCE
                ? cutOffSentence(cutOffWord)
                : view.why}
            </p>
          ) : undefined}
        </ToolLine>
      );
    case "card":
      return (
        <ArtifactCard
          artifact={view.artifact}
          {...(view.madeFrom ? { madeFrom: view.madeFrom } : {})}
        >
          {view.warnings?.length ? (
            <ArtifactBuildWarnings warnings={view.warnings} />
          ) : null}
        </ArtifactCard>
      );
    case "rename":
      return <ArtifactRenameCard artifact={view.artifact} from={view.from} />;
    case "pin":
      return <ArtifactPinCard artifact={view.artifact} pinned={view.pinned} />;
    case "list":
      return (
        <ArtifactListCard
          artifacts={view.artifacts}
          bot={view.bot}
          kind={view.kind}
          search={view.search}
        />
      );
    case "versions":
      return (
        <ArtifactVersionsCard
          artifact={view.artifact}
          versions={view.versions}
        />
      );
    case "share":
      return (
        <ArtifactShareCard artifact={view.artifact} shared={view.shared} />
      );
    case "export":
      return <ArtifactExportCard artifact={view.artifact} file={view.file} />;
    case "deleted":
      return <ArtifactDeletedCard deleted={view.deleted} />;
    case "duplicate":
      return (
        <ArtifactDuplicateCard artifact={view.artifact} from={view.from} />
      );
    case "access-asked":
      return <ArtifactAccessAskedCard requested={view.requested} />;
    case "requests":
      return (
        <ArtifactRequestsCard
          artifact={view.artifact}
          requests={view.requests}
        />
      );
    case "request-declined":
      return (
        <ArtifactRequestDeclinedCard
          artifact={view.artifact}
          request={view.request}
        />
      );
    case "notice":
      return <ArtifactNotice sentence={view.sentence} tone={view.tone} />;
    case "failed":
      return (
        <ToolLine failed failedLabel={view.failedLabel} label={view.label}>
          {view.why ? (
            <p className="whitespace-pre-wrap text-muted-foreground">
              {view.why}
            </p>
          ) : undefined}
        </ToolLine>
      );
  }
}
