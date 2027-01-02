import { useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconInbox } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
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
  type ClosedItem,
  chiefOfStaffClosedQueryOptions,
  chiefOfStaffCoverageQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { NotReadYet } from "@/lib/value-unknown";
import { useBotFinishes, useBotNames, useBotSeeds } from "./coverage-rows";
import { HeldWhy } from "./held-why";

const EVERY_BOT = "every";

/**
 * What it closed in the last 30 days of what the Bots reported: raised to the person as one of its
 * own, or held back as not needing them. Every Bot's, or one Bot's. On the Settings screen, beside
 * Activity, which says each look.
 */
export function ClosedSection({ enabled }: { enabled: boolean }) {
  const [bot, setBot] = useState<string>(EVERY_BOT);
  const coverage = useQuery({ ...chiefOfStaffCoverageQueryOptions(), enabled });
  const closed = useQuery({
    ...chiefOfStaffClosedQueryOptions(bot === EVERY_BOT ? undefined : bot),
    enabled,
  });
  const seeds = useBotSeeds();
  const finishes = useBotFinishes();
  const listed = useBotNames();
  const names = new Map([
    ...(listed ?? []),
    ...(coverage.data ?? []).map(
      (covered) => [covered.botId, covered.name] as const,
    ),
  ]);
  const items = closed.data ?? [];
  const raised = items.filter((entry) => entry.outcome === "raised").length;
  const chosen = bot === EVERY_BOT ? "Every Bot" : (names.get(bot) ?? "A Bot");
  return (
    <PageSection
      action={
        coverage.data && coverage.data.length > 1 ? (
          <Select
            onValueChange={(value) => setBot(String(value ?? EVERY_BOT))}
            value={bot}
          >
            <SelectTrigger aria-label="Whose reports" size="sm">
              <SelectValue>{chosen}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end" alignItemWithTrigger={false} sticky>
              <SelectItem value={EVERY_BOT}>Every Bot</SelectItem>
              {coverage.data.map((covered) => (
                <SelectItem key={covered.botId} value={covered.botId}>
                  {covered.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null
      }
      count={closed.data ? items.length : undefined}
      description={
        closed.data && items.length > 0
          ? `Raised ${raised}, held back ${items.length - raised}, in the last 30 days.`
          : "What your Bots reported in the last 30 days, and what it did with each."
      }
      title="What it closed"
    >
      {!enabled ? null : closed.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading what it closed"
          read={closed}
          rows={3}
          said="Couldn't load what it closed. Try again in a moment."
        />
      ) : closed.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            closed.error,
            "Couldn't load what it closed. Try again in a moment.",
          )}
        </p>
      ) : items.length === 0 ? (
        <PageEmpty icon={IconInbox} title="Nothing yet">
          What your Bots report shows here once it has looked.
        </PageEmpty>
      ) : (
        <PageRows>
          {items.map((entry, index) => (
            <Fragment key={entry.item.id}>
              {index > 0 ? <Separator /> : null}
              <ClosedRow
                entry={entry}
                finish={finishes?.get(entry.item.botId)}
                name={names.get(entry.item.botId) ?? "A Bot"}
                seed={seeds?.get(entry.item.botId) || entry.item.botId}
              />
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** One thing a Bot reported: whose, what, when it was closed, and raised or held back. */
function ClosedRow({
  entry,
  finish,
  name,
  seed,
}: {
  entry: ClosedItem;
  finish: string | null | undefined;
  name: string;
  seed: string;
}) {
  const raised = entry.outcome === "raised";
  return (
    <Item data-outcome={entry.outcome} data-row="closed-row" size="sm">
      <ItemMedia>
        <AbstractAvatar finish={finish} name={name} seed={seed} size={28} />
      </ItemMedia>
      <ItemContent>
        {/* What was reported, whole: a sentence cut at a phone's width hides what it was. */}
        <ItemTitle>{entry.item.title}</ItemTitle>
        <ItemDescription>
          {name} · {relativeTime(entry.closedAt)}
        </ItemDescription>
        {raised ? null : <HeldWhy why={entry.why} />}
      </ItemContent>
      <ItemActions>
        <Badge variant={raised ? "success" : "muted"}>
          {raised ? "Raised" : "Held back"}
        </Badge>
      </ItemActions>
    </Item>
  );
}
