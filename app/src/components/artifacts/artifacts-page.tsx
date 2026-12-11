import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  IconChevronRight,
  IconLayoutCollage,
  IconLayoutGrid,
  IconList,
  IconPinFilled,
  IconSearch,
} from "@/components/icons";
import { PageEmpty, PageRows, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  type ArtifactKind,
  type ArtifactListView,
  type ArtifactSummary,
  artifactListQueryOptions,
} from "@/lib/artifacts/queries";
import { artifactReadRefused } from "@/lib/artifacts/refusal";
import { KIND_NAMES, KINDS, kindName } from "@/lib/artifacts/words";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { ArtifactGlimpse } from "./artifact-glimpse";
import { KindIcon } from "./kind-icon";

export type ArtifactsLayout = "grid" | "list";

export type ArtifactsFilter = {
  view: ArtifactListView;
  kind: ArtifactKind | undefined;
  search: string;
  layout: ArtifactsLayout;
};

const VIEWS: { view: ArtifactListView; label: string }[] = [
  { view: "all", label: "All" },
  { view: "mine", label: "Mine" },
  { view: "shared", label: "Shared with me" },
  { view: "pinned", label: "Pinned" },
];

/** What each list says when it has nothing yet, and how something arrives in it. */
const EMPTY: Record<ArtifactListView, { title: string; says: string }> = {
  all: {
    title: "No artifacts yet",
    says: "When a Bot makes a document, a deck, a dashboard or a page for you, it shows up here.",
  },
  mine: {
    title: "None of your own yet",
    says: "Ask a Bot for a report, a deck or a dashboard, and what it makes for you shows up here.",
  },
  shared: {
    title: "Nothing shared with you yet",
    says: "When somebody shares an artifact with you, it shows up here.",
  },
  pinned: {
    title: "Nothing pinned",
    says: "Pin an artifact from its menu to keep it at hand here.",
  },
};

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Every artifact the person can open: All, their own, those shared with them, and those they pinned,
 * with a search by title, a filter by kind, and a grid of glimpses or a list of rows. Opening one
 * shows it full page, over the list (`routes/_authed/_app/artifacts.tsx`).
 *
 * DEVIATES FROM THE ROWS-ONLY LAYOUT, on purpose. The grid is a set of separate cards, as the
 * Connections tiles are, because an artifact is picked out by how it looks, not read down as a list.
 * So the page is `wide`: three cards a row on a desktop window, two when the column is narrower,
 * one on a phone. The list is the usual `PageRows`.
 */
export function ArtifactsPage({
  filter,
  onFilterChange,
  onOpen,
  openId,
}: {
  filter: ArtifactsFilter;
  onFilterChange: (next: Partial<ArtifactsFilter>) => void;
  onOpen: (artifactId: string) => void;
  /** The artifact open over the list, marked in it. */
  openId: string | undefined;
}) {
  const [typed, setTyped] = useState(filter.search);
  const search = useDebounced(typed.trim(), 250);
  useEffect(() => {
    if (search !== filter.search) onFilterChange({ search });
  }, [search, filter.search, onFilterChange]);

  const list = useInfiniteQuery(
    artifactListQueryOptions({
      view: filter.view,
      kind: filter.kind,
      search: filter.search || undefined,
    }),
  );
  const me = useQuery(currentUserQueryOptions()).data?.id;
  const artifacts = list.data?.pages.flatMap((page) => page.artifacts);
  const narrowed = filter.search !== "" || filter.kind !== undefined;

  return (
    <PageShell
      description="Documents, decks, dashboards and pages your Bots made, and the ones shared with you."
      title="Artifacts"
      width="wide"
    >
      <nav aria-label="Which artifacts" className="flex flex-wrap gap-1">
        {VIEWS.map(({ view, label }) => (
          <Button
            aria-current={filter.view === view ? "page" : undefined}
            className={cn(filter.view === view && "bg-muted text-foreground")}
            key={view}
            onClick={() => onFilterChange({ view })}
            size="sm"
            variant="ghost"
          >
            {label}
          </Button>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-0 flex-1 basis-56">
          <InputGroupAddon>
            <IconSearch />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search artifacts"
            onChange={(event) => setTyped(event.target.value)}
            placeholder="Search by title"
            value={typed}
          />
        </InputGroup>
        <Select
          items={{ all: "Every kind", ...KIND_NAMES }}
          onValueChange={(value) =>
            onFilterChange({
              kind:
                typeof value === "string" && value !== "all"
                  ? (value as ArtifactKind)
                  : undefined,
            })
          }
          value={filter.kind ?? "all"}
        >
          <SelectTrigger aria-label="Kind" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Every kind</SelectItem>
            {KINDS.map((kind) => (
              <SelectItem key={kind} value={kind}>
                {KIND_NAMES[kind]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <fieldset className="m-0 flex min-w-0 items-center gap-0.5 border-0 p-0">
          <legend className="sr-only">Show as</legend>
          <Button
            aria-label="Grid"
            aria-pressed={filter.layout === "grid"}
            className={cn(
              filter.layout === "grid" && "bg-muted text-foreground",
            )}
            onClick={() => onFilterChange({ layout: "grid" })}
            size="icon"
            variant="ghost"
          >
            <IconLayoutGrid />
          </Button>
          <Button
            aria-label="List"
            aria-pressed={filter.layout === "list"}
            className={cn(
              filter.layout === "list" && "bg-muted text-foreground",
            )}
            onClick={() => onFilterChange({ layout: "list" })}
            size="icon"
            variant="ghost"
          >
            <IconList />
          </Button>
        </fieldset>
      </div>
      {list.isPending ? null : list.error && !artifacts ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {artifactReadRefused(list.error) ??
            loadFailure(
              list.error,
              "Couldn't load your artifacts. Try again in a moment.",
            )}
        </p>
      ) : !artifacts || artifacts.length === 0 ? (
        narrowed ? (
          <PageEmpty icon={IconSearch} title="No matches">
            {filter.search
              ? `No artifact matches “${filter.search}”. Clear the search to see them all.`
              : `There are no ${kindName(filter.kind ?? "").toLowerCase()} artifacts here.`}
          </PageEmpty>
        ) : (
          <PageEmpty icon={IconLayoutCollage} title={EMPTY[filter.view].title}>
            {EMPTY[filter.view].says}
          </PageEmpty>
        )
      ) : filter.layout === "grid" ? (
        // The columns follow the column's own width, not the window's: the sidebar takes a share of
        // the window that a breakpoint can't see.
        <div className="@container mt-4">
          <ul
            aria-label="Artifacts"
            className="grid grid-cols-1 gap-2 @md:grid-cols-2 @3xl:grid-cols-3"
          >
            {artifacts.map((artifact) => (
              <li key={artifact.id}>
                <ArtifactTile
                  artifact={artifact}
                  me={me}
                  onOpen={onOpen}
                  open={artifact.id === openId}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <PageRows>
          {artifacts.map((artifact, index) => (
            <div key={artifact.id}>
              {index > 0 ? <Separator /> : null}
              <ArtifactRow
                artifact={artifact}
                me={me}
                onOpen={onOpen}
                open={artifact.id === openId}
              />
            </div>
          ))}
        </PageRows>
      )}
      {list.hasNextPage ? (
        <div className="mt-4 flex justify-center">
          <Button
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
            variant="outline"
          >
            {list.isFetchingNextPage ? "Loading more…" : "Show more"}
          </Button>
        </div>
      ) : null}
    </PageShell>
  );
}

/**
 * Kind, when it last changed, and whose it is when it isn't the person's own: "Dashboard · Updated
 * 2 hours ago · Sam Ortiz".
 */
function metaLine(artifact: ArtifactSummary, me: string | undefined): string {
  const owner =
    artifact.owner.id !== me && artifact.owner.name
      ? ` · ${artifact.owner.name}`
      : "";
  return `${kindName(artifact.kind)} · Updated ${relativeTime(artifact.updatedAt)}${owner}`;
}

/**
 * One artifact in the grid, as the Settings gallery draws a component: its name 16px semibold and
 * the line under it at 12px over a glimpse of it, on a card 20px in from its edges. The kind's icon
 * stands before the name, bare, as a file's kind does (docs/app-guidelines.md, "The look", rule 7).
 * The whole card opens it, and keyboard focus is the card's solid ring.
 */
function ArtifactTile({
  artifact,
  me,
  onOpen,
  open,
}: {
  artifact: ArtifactSummary;
  me: string | undefined;
  onOpen: (artifactId: string) => void;
  open: boolean;
}) {
  return (
    <Card
      className={cn(
        "relative flex h-full flex-col gap-6 p-5 transition-colors hover:bg-muted has-focus-visible:border-ring",
        open && "bg-muted",
      )}
      data-artifact-id={artifact.id}
      data-slot="artifact-tile"
    >
      <div className="flex min-w-0 items-start gap-2">
        <KindIcon
          className="mt-1 size-4 shrink-0 text-muted-foreground"
          kind={artifact.kind}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {/* The whole tile opens it: the button's box covers the card. */}
          <button
            aria-current={open || undefined}
            className="block w-full truncate text-left font-semibold text-base leading-6 outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring"
            onClick={() => onOpen(artifact.id)}
            type="button"
          >
            {artifact.title}
          </button>
          <p className="truncate text-muted-foreground text-xs">
            {metaLine(artifact, me)}
          </p>
        </div>
        {artifact.pinned ? (
          <IconPinFilled
            aria-label="Pinned"
            className="mt-1 size-4 shrink-0 text-muted-foreground"
          />
        ) : null}
      </div>
      <ArtifactGlimpse
        artifactId={artifact.id}
        className="mt-auto h-40 rounded-md border border-border"
        kind={artifact.kind}
        title={artifact.title}
      />
    </Card>
  );
}

function ArtifactRow({
  artifact,
  me,
  onOpen,
  open,
}: {
  artifact: ArtifactSummary;
  me: string | undefined;
  onOpen: (artifactId: string) => void;
  open: boolean;
}) {
  return (
    <Item
      aria-current={open || undefined}
      data-artifact-id={artifact.id}
      className={cn("cursor-pointer text-left", open && "bg-muted")}
      render={<button onClick={() => onOpen(artifact.id)} type="button" />}
      size="sm"
    >
      <ItemMedia variant="icon">
        <KindIcon kind={artifact.kind} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="truncate">{artifact.title}</ItemTitle>
        <ItemDescription className="truncate">
          {metaLine(artifact, me)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {artifact.pinned ? (
          <IconPinFilled
            aria-label="Pinned"
            className="size-3.5 text-muted-foreground"
          />
        ) : null}
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
