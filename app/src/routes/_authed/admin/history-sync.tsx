import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { IconChevronRight } from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useRedesign } from "@/lib/deployment/queries";
import {
  HISTORY_SYNC_SENTENCE,
  HISTORY_SYNC_TITLE,
  SOURCE_WORDS,
  syncSummary,
} from "@/lib/import-sync/format";
import {
  HISTORY_SYNC_SOURCES,
  type HistorySync,
  historySyncListQueryOptions,
} from "@/lib/import-sync/queries";
import { loadFailure } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";

export const Route = createFileRoute("/_authed/admin/history-sync")({
  component: HistorySyncPage,
});

/**
 * Admin, Enterprise history: the two sources OpenBot can keep in step, Claude Enterprise and
 * ChatGPT Enterprise, each a row that says where it stands and opens its own screen, where an admin
 * connects it, sees its last sync, pauses it or disconnects it.
 */
export function HistorySyncPage() {
  const syncs = useQuery(historySyncListQueryOptions());
  const redesign = useRedesign();
  const rows = syncs.data ? <SourceRows syncs={syncs.data} /> : null;
  return (
    <PageShell description={HISTORY_SYNC_SENTENCE} title={HISTORY_SYNC_TITLE}>
      {syncs.isPending ? (
        <NotReadYet
          loading="Loading enterprise history"
          read={syncs}
          said="Couldn't load enterprise history. Try again in a moment."
        />
      ) : syncs.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            syncs.error,
            "Couldn't load enterprise history. Try again in a moment.",
          )}
        </p>
      ) : redesign ? (
        // The new design heads the rows as the design does: Sources.
        <PageSection title="Sources">{rows}</PageSection>
      ) : (
        rows
      )}
    </PageShell>
  );
}

/** Claude Enterprise and ChatGPT Enterprise, each a row that opens its own screen. */
function SourceRows({ syncs }: { syncs: readonly HistorySync[] }) {
  return (
    <PageRows>
      {HISTORY_SYNC_SOURCES.map((source, index) => {
        const words = SOURCE_WORDS[source];
        const sync = syncs.find((each) => each.source === source);
        return (
          <Fragment key={source}>
            <Item
              render={(props) => (
                <Link
                  {...props}
                  params={{ source }}
                  to="/admin/history-sync/$source"
                />
              )}
              size="sm"
            >
              <ItemMedia>
                <HarnessMark id={words.mark} name={words.name} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{words.name}</ItemTitle>
                <ItemDescription>{syncSummary(sync)}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
            {index !== HISTORY_SYNC_SOURCES.length - 1 && <Separator />}
          </Fragment>
        );
      })}
    </PageRows>
  );
}
