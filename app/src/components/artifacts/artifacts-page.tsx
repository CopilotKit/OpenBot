import {
  IconChevronRight,
  IconLayoutGrid,
  IconList,
  IconPinFilled,
  IconSearch,
  IconSparkles,
} from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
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
  type Artifact,
  type ArtifactKind,
  type ArtifactScope,
  artifactListQueryOptions,
} from "@/lib/artifacts/queries";
import { authorName, KIND_NAMES, KINDS, kindName } from "@/lib/artifacts/words";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { ArtifactGlimpse } from "./artifact-glimpse";
import { KindIcon } from "./kind-icon";

export type ArtifactsView = "grid" | "list";

export type ArtifactsFilter = {
  scope: ArtifactScope;
  kind: ArtifactKind | undefined;
  search: string;
  view: ArtifactsView;
};

const SCOPES: { scope: ArtifactScope; label: string }[] = [
  { scope: "all", label: "All" },
  { scope: "mine", label: "Mine" },
  { scope: "shared", label: "Shared with me" },
  { scope: "pinned", label: "Pinned" },
];

/** What each list says when it has nothing yet, and how something arrives in it. */
const EMPTY: Record<ArtifactScope, { title: string; says: string }> = {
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
 * with a search, a filter by kind, and a grid of glimpses or a list of rows. Opening one shows it in
 * the panel beside the list.
 *
 * DEVIATES FROM THE ROWS-ONLY LAYOUT, on purpose. The grid is a set of separate cards, as the
 * Connections tiles are, because an artifact is picked out by how it looks, not read down as a list.
 * The list view is the usual `PageRows`.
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
  /** The artifact open in the panel, marked in the list. */
  openId: string | undefined;
}) {
  const [typed, setTyped] = useState(filter.search);
  const search = useDebounced(typed.trim(), 250);
  useEffect(() => {
    if (search !== filter.search) onFilterChange({ search });
  }, [search, filter.search, onFilterChange]);

  const list = useInfiniteQuery(
    artifactListQueryOptions({
      scope: filter.scope,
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
    >
      <nav aria-label="Which artifacts" className="flex flex-wrap gap-1">
        {SCOPES.map(({ scope, label }) => (
          <Button
            aria-current={filter.scope === scope ? "page" : undefined}
            className={cn(filter.scope === scope && "bg-muted text-foreground")}
            key={scope}
            onClick={() => onFilterChange({ scope })}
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
            aria-pressed={filter.view === "grid"}
            className={cn(filter.view === "grid" && "bg-muted text-foreground")}
            onClick={() => onFilterChange({ view: "grid" })}
            size="icon"
            variant="ghost"
          >
            <IconLayoutGrid />
          </Button>
          <Button
            aria-label="List"
            aria-pressed={filter.view === "list"}
            className={cn(filter.view === "list" && "bg-muted text-foreground")}
            onClick={() => onFilterChange({ view: "list" })}
            size="icon"
            variant="ghost"
          >
            <IconList />
          </Button>
        </fieldset>
      </div>
      {list.isPending ? null : list.error && !artifacts ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(list.error, "Couldn't load your artifacts.")}
        </p>
      ) : !artifacts || artifacts.length === 0 ? (
        narrowed ? (
          <PageEmpty icon={IconSearch} title="No matches">
            {filter.search
              ? `No artifact matches “${filter.search}”.`
              : `No ${kindName(filter.kind ?? "").toLowerCase()} artifacts here.`}
          </PageEmpty>
        ) : (
          <PageEmpty icon={IconSparkles} title={EMPTY[filter.scope].title}>
            {EMPTY[filter.scope].says}
          </PageEmpty>
        )
      ) : filter.view === "grid" ? (
        <ul
          aria-label="Artifacts"
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2"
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

/** Kind, version and the last change: "Document · v3 · Researcher for you, 2 hours ago". */
function metaLine(artifact: Artifact, me: string | undefined): string {
  return `${kindName(artifact.kind)} · v${artifact.latestVersion} · ${authorName(artifact.updatedBy, me)}, ${relativeTime(artifact.updatedAt)}`;
}

function ArtifactTile({
  artifact,
  me,
  onOpen,
  open,
}: {
  artifact: Artifact;
  me: string | undefined;
  onOpen: (artifactId: string) => void;
  open: boolean;
}) {
  return (
    <Card
      className={cn(
        "relative overflow-hidden transition-colors hover:border-ring",
        open && "border-ring",
      )}
      data-slot="artifact-tile"
    >
      <ArtifactGlimpse
        artifactId={artifact.id}
        className="h-32"
        kind={artifact.kind}
        link={artifact.link}
        title={artifact.title}
        version={artifact.latestVersion}
      />
      <div className="flex items-start gap-3 border-border border-t p-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-background text-muted-foreground ring-1 ring-border">
          <KindIcon className="size-4" kind={artifact.kind} />
        </span>
        <div className="min-w-0 flex-1">
          {/* The whole tile opens it: the button's box covers the card. */}
          <button
            aria-current={open || undefined}
            className="block w-full truncate text-left font-medium text-sm outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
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
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        ) : null}
      </div>
    </Card>
  );
}

function ArtifactRow({
  artifact,
  me,
  onOpen,
  open,
}: {
  artifact: Artifact;
  me: string | undefined;
  onOpen: (artifactId: string) => void;
  open: boolean;
}) {
  return (
    <Item
      aria-current={open || undefined}
      className={cn(
        "cursor-pointer text-left hover:bg-muted",
        open && "bg-muted",
      )}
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
