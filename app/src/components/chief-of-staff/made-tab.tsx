import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { KindIcon } from "@/components/artifacts/kind-icon";
import { IconChevronRight, IconFiles } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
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
import { Separator } from "@/components/ui/separator";
import {
  chiefOfStaffMadeQueryOptions,
  type MadeEntry,
} from "@/lib/chief-of-staff/queries";
import { ClientError } from "@/lib/client";
import { loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { NotReadYet } from "@/lib/value-unknown";
import { useBotFinishes, useBotNames, useBotSeeds } from "./coverage-rows";
import { ChiefOfStaffFrame, RoutineRunsAreOnRoutines } from "./page-frame";

/** What the Made tab says while there is nothing on it. */
export const MADE_EMPTY =
  "Documents, decks and other artifacts your Bots make for you show up here.";

/**
 * The Made tab: the artifacts the Chief of Staff and the Bots it covers made for the person, newest
 * first, each opening where it lives, as Claude Duet's Make tab lists the briefs, decks and documents
 * it made, and as Claude calls the same things artifacts. Read from the server's own list
 * (`listChiefOfStaffMade`, artifacts only today), one page at a time. Its sentence says artifacts,
 * not "what was finished": beside Tasks, "finished" read as finished tasks and routine runs.
 */
export function ChiefOfStaffMadeTab() {
  return (
    <ChiefOfStaffFrame
      description={
        <>
          Artifacts your Chief of Staff and the Bots it covers made for you,
          newest first. <RoutineRunsAreOnRoutines />
        </>
      }
      title="Made"
    >
      {() => <MadeList />}
    </ChiefOfStaffFrame>
  );
}

/**
 * The list itself, newest first, with Show more: the Made tab's, and in the new design the Made page
 * of Checks across Bots (checks-across-bots/made-page.tsx).
 */
export function MadeList() {
  const made = useInfiniteQuery(chiefOfStaffMadeQueryOptions());
  const names = useBotNames();
  const seeds = useBotSeeds();
  const finishes = useBotFinishes();
  const entries = made.data?.pages.flatMap((page) => page.made) ?? [];
  // A server from before Made has no list to read: the tab is empty, not broken.
  const older = made.error instanceof ClientError && made.error.status === 404;
  return (
    <PageSection
      // No heading of its own: the page's title says what the list is.
      className="mt-0"
    >
      {made.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading what was made"
          read={made}
          rows={3}
          said="Couldn't load what was made. Try again in a moment."
        />
      ) : made.error && !older ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            made.error,
            "Couldn't load what was made. Try again in a moment.",
          )}
        </p>
      ) : entries.length === 0 ? (
        <PageEmpty icon={IconFiles} title="Nothing made yet">
          {MADE_EMPTY}
        </PageEmpty>
      ) : (
        <>
          <PageRows>
            {entries.map((entry, index) => (
              <Fragment key={entry.id}>
                {index > 0 ? <Separator /> : null}
                <MadeRow
                  entry={entry}
                  finish={finishes?.get(entry.botId)}
                  name={names?.get(entry.botId) ?? "Your Bot"}
                  seed={seeds?.get(entry.botId) || entry.botId}
                />
              </Fragment>
            ))}
          </PageRows>
          {made.hasNextPage ? (
            <Button
              className="mt-4 self-start"
              disabled={made.isFetchingNextPage}
              onClick={() => void made.fetchNextPage()}
              size="sm"
              variant="outline"
            >
              {made.isFetchingNextPage ? "Loading…" : "Show more"}
            </Button>
          ) : null}
        </>
      )}
    </PageSection>
  );
}

/**
 * One thing made: what kind it is, its title, which Bot made it and when, opening where it lives (an
 * artifact at its own address, anything else in the conversation it was made in).
 */
function MadeRow({
  entry,
  finish,
  name,
  seed,
}: {
  entry: MadeEntry;
  finish: string | null | undefined;
  name: string;
  seed: string;
}) {
  const where =
    entry.artifactId !== null ? (
      <Link
        params={{ artifactId: entry.artifactId }}
        to="/artifacts/$artifactId"
      />
    ) : entry.conversationId !== null ? (
      <Link
        params={{ channelId: entry.conversationId }}
        to="/channel/$channelId"
      />
    ) : undefined;
  return (
    <Item
      data-made-kind={entry.kind}
      data-row="made-row"
      render={where}
      size="sm"
    >
      <ItemMedia variant="icon">
        <KindIcon kind={entry.artifactKind ?? "document"} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span className="truncate">{entry.title}</span>
        </ItemTitle>
        <ItemDescription className="flex items-center gap-1.5">
          <AbstractAvatar finish={finish} name={name} seed={seed} size={14} />
          <span className="truncate">
            {name} · {relativeTime(entry.madeAt)}
          </span>
        </ItemDescription>
      </ItemContent>
      {where ? (
        <ItemActions>
          <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </ItemActions>
      ) : null}
    </Item>
  );
}
