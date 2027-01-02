import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { IconChevronRight, IconPlug } from "@/components/icons";
import { DirectoryMark } from "@/components/plugins/directory-mark";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  appsQueryOptions,
  catalogueQueryOptions,
  directoryAppPagesQueryOptions,
  directorySlug,
} from "@/lib/apps/queries";
import { matchedActionWords } from "@/lib/plugins/tool-words";
import { CardRows } from "./admin-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";
import {
  counted,
  isObject,
  screenLinkOf,
  screensOf,
  text,
} from "./skills-card-parts";

/**
 * `find_connectors`: the connectors directory, searched as Add connector searches it, by name, by
 * category or by what a connector can do ("send an email"). Each match is drawn as Add connector's
 * row draws it: the app's mark, its name, the action that matched in words (or its summary where its
 * name or category matched), and Added where it is already on this OpenBot. Stacked rows, for the
 * narrow chat column; where more matched than the Bot read, the card says how many more, and opens
 * Add connector for the rest.
 *
 * Read-only, as the tool is: a row opens the connector's page (one already added, or one of
 * OpenBot's own), or, for a directory connector not added yet, Add connector searched for it, where
 * Connect is. Nothing here adds or connects; the Bot offers that with show_app_access.
 *
 * The tool's output carries no logos, so the marks come from the same directory read Add connector
 * makes for the same search (cached with it), OpenBot's own catalogue for its entries, and an added
 * app's page from the apps list. Until they answer, or where they can't, each row has the mark the
 * app ships for the service, else its initial, and its slug's page.
 */

/** One match as the tool sends it. */
export type FoundConnector = {
  id: string;
  name: string;
  summary: string | null;
  matchedAction: string | null;
  added: boolean;
};

function foundOf(value: unknown): FoundConnector | null {
  if (!isObject(value)) return null;
  const id = text(value.id);
  const name = text(value.name);
  if (!id || !name) return null;
  return {
    id,
    name,
    summary: text(value.summary) || null,
    matchedAction: text(value.matchedAction) || null,
    added: value.added === true,
  };
}

/** The matches, and how many the directory found of which they are the first. */
export function foundConnectorsOf(output: Record<string, unknown> | null): {
  connectors: FoundConnector[];
  total: number;
} {
  const connectors = (
    Array.isArray(output?.connectors) ? output.connectors : []
  )
    .map(foundOf)
    .filter((one): one is FoundConnector => one !== null);
  const total =
    typeof output?.total === "number" && output.total >= connectors.length
      ? output.total
      : connectors.length;
  return { connectors, total };
}

/** What the Bot searched for, in the caption's words: `for “send an email” in Email`. */
function soughtWords(args: Record<string, unknown>): string {
  const search = text(args.search);
  const category = text(args.category);
  return [search ? `for “${search}”` : "", category ? `in ${category}` : ""]
    .filter(Boolean)
    .join(" ");
}

/** Where a row goes, as a router link. */
type RowLink =
  | { to: "/connections/$key"; params: { key: string } }
  | { to: string; state: { appsSearch: string } };

/**
 * The marks and pages the tool's output doesn't carry: each directory entry's logo and the app it
 * was added as, from Add connector's own read for this search, and an added entry's app from the
 * apps list. Read only once the call has answered, and only what its rows need.
 */
function useDirectoryFacts(
  args: Record<string, unknown>,
  found: FoundConnector[],
  answered: boolean,
) {
  const search = text(args.search);
  const category = text(args.category);
  const fromDirectory = found.some((one) => one.id.startsWith("directory:"));
  const directory = useInfiniteQuery({
    ...directoryAppPagesQueryOptions(search, {
      matchActions: true,
      ...(category ? { category } : {}),
    }),
    enabled: answered && fromDirectory,
  });
  const apps = useQuery({
    ...appsQueryOptions(),
    enabled: answered && found.some((one) => one.added),
  });
  // OpenBot's own catalogue answers each entry's official logo (null for OpenBot's own apps).
  const catalogue = useQuery({
    ...catalogueQueryOptions(),
    enabled: answered && found.some((one) => one.id.startsWith("catalogue:")),
  });
  const catalogueLogos = new Map(
    (catalogue.data ?? []).map((entry) => [entry.key, entry.logo ?? null]),
  );
  const entries = new Map(
    (directory.data?.pages ?? [])
      .flatMap((page) => page.apps)
      .map((entry) => [entry.id, entry]),
  );
  const addedAs = new Map(
    (apps.data ?? []).flatMap((app) =>
      app.directoryEntryId ? [[app.directoryEntryId, app.id] as const] : [],
    ),
  );
  return {
    logo: (one: FoundConnector): string | null =>
      one.id.startsWith("catalogue:")
        ? (catalogueLogos.get(one.id.slice("catalogue:".length)) ?? null)
        : (entries.get(one.id)?.logo ?? null),
    appId: (one: FoundConnector): string | null =>
      one.id.startsWith("catalogue:")
        ? one.id.slice("catalogue:".length)
        : (entries.get(one.id)?.appId ?? addedAs.get(one.id) ?? null),
  };
}

function rowLink(
  one: FoundConnector,
  appId: string | null,
  browse: string | null,
): RowLink {
  const page = {
    to: "/connections/$key" as const,
    params: { key: appId ?? directorySlug(one.id) ?? one.id },
  };
  // OpenBot's own catalogue entries, and anything already added, have a page of their own.
  if (one.id.startsWith("catalogue:") || one.added) return page;
  // A directory connector not added yet: Add connector, searched for it, where Connect is.
  return browse ? { to: browse, state: { appsSearch: one.name } } : page;
}

function FoundRow({
  one,
  logo,
  link,
}: {
  one: FoundConnector;
  logo: string | null;
  link: RowLink;
}) {
  const said = matchedActionWords(one.id, one.matchedAction) ?? one.summary;
  return (
    <Item
      className="rounded-none hover:bg-foreground/5"
      data-added={one.added || undefined}
      data-connector={one.id}
      render={
        "params" in link ? (
          <Link params={link.params} to={link.to} />
        ) : (
          <Link state={link.state} to={link.to as never} />
        )
      }
      size="sm"
    >
      <DirectoryMark
        appId={directorySlug(one.id) ?? one.id.replace(/^catalogue:/, "")}
        logo={logo}
        name={one.name}
      />
      <ItemContent className="min-w-0">
        <ItemTitle className="block w-auto truncate">{one.name}</ItemTitle>
        {said ? (
          <ItemDescription
            data-matched={one.matchedAction ? "" : undefined}
            title={one.summary ?? undefined}
          >
            {said}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        {/* As Add connector's row says it: already on this OpenBot. */}
        {one.added ? (
          <span className="text-muted-foreground text-xs">Added</span>
        ) : null}
        <IconChevronRight
          aria-hidden
          className="size-4 text-muted-foreground"
        />
      </ItemActions>
    </Item>
  );
}

export function FindConnectorsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const { connectors, total } = foundConnectorsOf(output);
  const facts = useDirectoryFacts(args, connectors, state === "done");
  const [browse] = screensOf(output?.screens);
  const browsePath = browse?.path.startsWith("/connections/")
    ? browse.path
    : null;
  const sought = soughtWords(args);
  const title =
    state === "running"
      ? "Searching connectors"
      : state === "done"
        ? "Searched connectors"
        : "Connectors";
  const caption =
    total === 0
      ? "Nothing found."
      : [counted(total, "connector", "connectors"), sought]
          .filter(Boolean)
          .join(" ");
  const link = screenLinkOf(output?.screens);
  return (
    <SettingsReadCard
      caption={caption}
      icon={IconPlug}
      state={state}
      title={title}
      {...(link ? { link } : {})}
      {...(reason ? { reason } : {})}
    >
      {connectors.length > 0 ? (
        <CardRows>
          <ul aria-label="Connectors found" className="flex flex-col">
            {connectors.map((one, index) => (
              <li key={one.id}>
                {index > 0 ? <Separator /> : null}
                <FoundRow
                  link={rowLink(one, facts.appId(one), browsePath)}
                  logo={facts.logo(one)}
                  one={one}
                />
              </li>
            ))}
          </ul>
        </CardRows>
      ) : (
        <p className="text-muted-foreground text-sm" data-none-found>
          {sought ? `No connector found ${sought}.` : "No connector found."}
        </p>
      )}
      {total > connectors.length ? (
        <p className="text-muted-foreground text-xs" data-more>
          {`Showing ${connectors.length} of ${total}. The rest are in ${browse?.label ?? "Add connector"}.`}
        </p>
      ) : null}
    </SettingsReadCard>
  );
}
