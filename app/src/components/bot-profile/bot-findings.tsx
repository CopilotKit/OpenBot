import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconChevronDown, IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { statusWash } from "@/components/ui/status-tint";
import type { CheckInItem } from "@/lib/api/generated/model";
import { botCheckInItemsQueryOptions } from "@/lib/check-in-items/queries";
import { loadFailure, unavailableSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { NotReadYet, valueUnknown } from "@/lib/value-unknown";

/** The three states a finding is in for the person, as the design's Findings list says them. */
export type FindingState = "For review" | "Opened" | "Dismissed";

/**
 * Where one finding stands for the person: dismissed; opened, once they opened its page or started
 * work on it; else for review. Read from what the server keeps (`status`, `openedAt`), never guessed.
 */
export function findingState(item: CheckInItem): FindingState {
  if (item.status === "dismissed") return "Dismissed";
  if (item.status === "started" || item.openedAt) return "Opened";
  return "For review";
}

/**
 * A BOT'S FINDINGS, on its page in the new design: everything its proactivity raised for the person,
 * newest first, each with where it stands ("For review · Gmail", "Opened · Google Drive",
 * "Dismissed · Slack") and opening its page in Inbox, where it is worked on, dismissed or rated.
 *
 * It takes the place of the old board's "From proactivity" half on a Bot's page: what was open there
 * is "For review" here, and what the person already dealt with stays listed with its state. A list
 * that didn't load says so with Retry, and a long one opens 20 at a time under "Show more". Nothing
 * is drawn for a Bot that never found anything.
 */
export function BotFindings({ botId }: { botId: string }) {
  const read = useInfiniteQuery(botCheckInItemsQueryOptions(botId));
  const items = read.data?.pages.flatMap((page) => page.checkInItems) ?? [];
  // Not drawn without findings, so nothing while on its way; unreadable says so instead.
  if (read.isPending)
    return valueUnknown(read) ? (
      <PageSection title="Findings">
        <NotReadYet
          loading="Loading this Bot's findings"
          read={read}
          said="Couldn't load this Bot's findings. Try again in a moment."
        />
      </PageSection>
    ) : null;
  if (read.error && items.length === 0)
    return (
      <PageSection title="Findings">
        <FindingsFailure
          error={read.error}
          onRetry={() => void read.refetch()}
          retrying={read.isRefetching}
        />
      </PageSection>
    );
  if (items.length === 0) return null;
  return (
    <PageSection
      description="What its proactivity found for you."
      title="Findings"
    >
      <PageRows>
        {items.map((item, index) => (
          <Fragment key={item.id}>
            {index > 0 ? <Separator /> : null}
            <FindingRow item={item} />
          </Fragment>
        ))}
      </PageRows>
      {read.error ? (
        <div className="mt-2">
          <FindingsFailure
            error={read.error}
            onRetry={() => void read.fetchNextPage()}
            retrying={read.isFetchingNextPage}
          />
        </div>
      ) : read.hasNextPage ? (
        <Button
          className="mt-2 text-muted-foreground"
          disabled={read.isFetchingNextPage}
          onClick={() => void read.fetchNextPage()}
          size="sm"
          variant="outline"
        >
          {read.isFetchingNextPage ? "Loading…" : "Show more"}
          <IconChevronDown />
        </Button>
      ) : null}
    </PageSection>
  );
}

function FindingRow({ item }: { item: CheckInItem }) {
  const state = findingState(item);
  return (
    <Item
      data-finding={item.id}
      data-finding-state={state}
      render={
        <Link params={{ itemId: item.id }} to="/inbox/findings/$itemId" />
      }
      size="sm"
    >
      <ItemContent>
        <ItemTitle
          className={cn(state === "Dismissed" && "text-muted-foreground")}
        >
          {item.title}
        </ItemTitle>
        <ItemDescription>
          {[state, item.sourceApp].filter(Boolean).join(" · ")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/** The list, or its next page, that didn't load: why, in the server's words, and Retry. */
function FindingsFailure({
  error,
  onRetry,
  retrying,
}: {
  error: Error;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div
      className={cn(
        "mt-2 flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5",
        // OpenBot holding off for now is not a failure, and isn't drawn as one (lib/load-failure.tsx).
        unavailableSaid(error)
          ? "border-border bg-muted/40"
          : cn("border-destructive/30", statusWash.destructive),
      )}
      data-findings-failure=""
      role="alert"
    >
      <p className="text-sm">
        {loadFailure(error, "Couldn't load what this Bot found.")}
      </p>
      <Button disabled={retrying} onClick={onRetry} size="sm" variant="outline">
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}
