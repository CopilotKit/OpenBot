import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { Card } from "@/components/ui/card";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  conversationsWords,
  dayName,
  dayTick,
  footnote,
  perDaySummary,
  type Tile,
} from "@/lib/bot-usage/words";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { rowWords } from "@/lib/bot-admin/viewer-words";
import { ClientError } from "@/lib/client";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { useBilling } from "@/lib/licence/use-billing";
import { loadFailure } from "@/lib/load-failure";
import { modelNameIn } from "@/lib/models/names";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { cn } from "@/lib/utils";

/**
 * The pieces Bot Admin's usage is drawn with, on the Activity tab, on Bot Admin home and in the
 * `get_bot_usage` card alike: a tile per number with what it is against the days before, the
 * conversations per day as bars, and the people who used a Bot most. Built from the app's own Card,
 * chart and rows, as the Usage screens draw theirs (components/usage/usage-report.tsx), so the three
 * read as the app's and as one another.
 */

/**
 * A model as the model picker names it (`modelNameIn`): the catalogue's label where the picker
 * offers it, else the rule the catalogue names models by ("claude-sonnet-5-5" is Claude Sonnet 5.5).
 */
export function useModelName(): (id: string) => string {
  const catalogue = useQuery(modelCatalogueQueryOptions());
  return (id) => modelNameIn(catalogue.data, id);
}

/**
 * What to know about the numbers, under the tiles. Requests with no known price are told of once it is
 * known whether this OpenBot is on the monthly plan, so the sentence never changes as it is read.
 */
export function UsageFootnote({
  unpricedRequests,
}: {
  unpricedRequests: number;
}) {
  const { status, cloud, isPending } = useBilling();
  // The monthly plan is a license's. An organization's own plan has no model fee to tell of.
  const monthly = status !== "none" && !cloud;
  return (
    <p className="text-muted-foreground text-xs" data-slot="usage-footnote">
      {footnote(isPending && !cloud ? 0 : unpricedRequests, monthly)}
    </p>
  );
}

/**
 * A read the server refused with `BOT_ADMIN_OFF` means Bot Admin was switched off while the page was
 * open: whether Bot Admin is offered here is read again (`useBotAdmin`'s own read), so everything of
 * it goes from the page at once, as every Bot Admin read does.
 */
function useRefreshWhenBotAdminOff(error: Error) {
  const queryClient = useQueryClient();
  const off = error instanceof ClientError && error.code === "BOT_ADMIN_OFF";
  useEffect(() => {
    if (off)
      void queryClient.invalidateQueries({
        queryKey: botAdminQueryOptions().queryKey,
      });
  }, [off, queryClient]);
}

/** The refusals that are answers, not failures: Bot Admin is off here, or it isn't theirs to see. */
const REFUSALS = new Set(["BOT_ADMIN_OFF", "PERMISSION_DENIED"]);

/**
 * What a usage read that didn't come back says. A refusal (`BOT_ADMIN_OFF`, `PERMISSION_DENIED`) is
 * the server answering, so its own sentence is said calmly and nothing else is drawn; anything else
 * failed, and says so in red, as every load failure does (`loadFailure`).
 */
export function UsageFailure({ error, own }: { error: Error; own: string }) {
  useRefreshWhenBotAdminOff(error);
  if (error instanceof ClientError && error.code && REFUSALS.has(error.code))
    return (
      <p
        className="text-muted-foreground text-sm"
        data-refused={error.code}
        role="status"
      >
        {error.said ?? error.message}
      </p>
    );
  return (
    <p className="text-destructive text-sm" role="alert">
      {loadFailure(error, own)}
    </p>
  );
}

/**
 * One number, with its label above it and what to know under it: the prototype's stat card. A
 * group named by its label, so a person (and a test) finds "Runs" by its name, not by where it sits.
 */
export function UsageTile({ tile }: { tile: Tile }) {
  return (
    <Card
      aria-label={tile.label}
      className="flex min-w-0 flex-col gap-1 p-4"
      data-slot="usage-tile"
      role="group"
    >
      <span className="text-muted-foreground text-xs">{tile.label}</span>
      <span
        className="font-semibold text-2xl tabular-nums tracking-tight"
        data-tile-value=""
      >
        {tile.value}
      </span>
      {tile.notes.map((note) => (
        <span
          className={cn(
            "text-xs",
            note.tone === "failed"
              ? "text-destructive"
              : "text-muted-foreground",
          )}
          data-tile-note={note.tone ?? ""}
          key={note.words}
        >
          {note.words}
        </span>
      ))}
      {tile.change ? (
        <span
          className="text-muted-foreground text-xs"
          data-trend={tile.change.trend}
        >
          {tile.change.words}
        </span>
      ) : null}
    </Card>
  );
}

/**
 * The tiles side by side where there is room and two by two in the chat column. `columns="two"` is
 * for the card a Bot draws, where the column is narrow whatever the window is.
 */
export function UsageTiles({
  tiles,
  columns = "responsive",
}: {
  tiles: readonly Tile[];
  columns?: "responsive" | "two";
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-3",
        columns === "responsive" &&
          (tiles.length > 4
            ? "md:grid-cols-3 lg:grid-cols-5"
            : "md:grid-cols-4"),
      )}
      data-slot="usage-tiles"
    >
      {tiles.map((tile) => (
        <UsageTile key={tile.label} tile={tile} />
      ))}
    </div>
  );
}

const PER_DAY: ChartConfig = {
  conversations: { label: "Conversations", color: "var(--chart-1)" },
};

/**
 * Conversations per day, oldest first, as bars: the scheme's first chart color, a day's name and its
 * count on the pointer, the first and last day under the bars. The whole chart is one picture named
 * by its sentence ("42 conversations over the last 7 days, busiest on Dec 15"), as the prototype's.
 */
export function PerDayChart({
  perDay,
  days,
  className,
}: {
  perDay: readonly { date: string; conversations: number }[];
  days: number;
  className?: string;
}) {
  const first = perDay[0];
  const last = perDay.at(-1);
  return (
    <Card
      className={cn("flex flex-col gap-2 p-4", className)}
      data-slot="per-day"
    >
      <div aria-label={perDaySummary(perDay, days)} role="img">
        <ChartContainer className="aspect-auto h-40 w-full" config={PER_DAY}>
          <BarChart
            data={[...perDay]}
            margin={{ left: 0, right: 0, top: 4, bottom: 0 }}
          >
            <CartesianGrid vertical={false} />
            <XAxis dataKey="date" hide />
            <YAxis
              allowDecimals={false}
              axisLine={false}
              tickLine={false}
              width={32}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) => {
                    const date = payload?.[0]?.payload?.date;
                    return typeof date === "string" ? dayName(date) : null;
                  }}
                />
              }
              cursor={false}
            />
            <Bar
              dataKey="conversations"
              fill="var(--color-conversations)"
              isAnimationActive={false}
            />
          </BarChart>
        </ChartContainer>
      </div>
      {first && last ? (
        <div
          aria-hidden
          className="flex justify-between text-muted-foreground text-xs"
        >
          <span>{dayTick(first.date)}</span>
          <span>{dayTick(last.date)}</span>
        </div>
      ) : null}
    </Card>
  );
}

/**
 * The people who used a Bot most, most first: a circle, their name, their conversations and a bar
 * against the first. Never what anybody wrote.
 */
export function MostActiveRows({
  people,
}: {
  people: readonly { personId: string; name: string; conversations: number }[];
}) {
  const most = Math.max(1, ...people.map((person) => person.conversations));
  const viewerId = useViewerId();
  return (
    <ol aria-label="Most active" className="contents">
      {people.map((person, index) => (
        <li className="contents" key={person.personId}>
          {index > 0 ? <Separator /> : null}
          {/* The count stays beside the name in a narrow column: the name gives way, not the row. */}
          <Item className="flex-nowrap" data-person={person.personId} size="sm">
            <ItemMedia>
              <PersonAvatar
                person={{ name: person.name, email: "", image: null }}
              />
            </ItemMedia>
            <ItemContent className="min-w-0 gap-1.5">
              <ItemTitle className="w-full">
                <span className="min-w-0 truncate">
                  {rowWords(
                    { id: person.personId, name: person.name },
                    viewerId,
                  )}
                </span>
              </ItemTitle>
              <div
                aria-hidden
                className="h-1 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-chart-1"
                  style={{
                    width: `${Math.round((person.conversations / most) * 100)}%`,
                  }}
                />
              </div>
            </ItemContent>
            <ItemActions className="shrink-0">
              <span className="text-muted-foreground text-sm tabular-nums">
                {conversationsWords(person.conversations)}
              </span>
            </ItemActions>
          </Item>
        </li>
      ))}
    </ol>
  );
}
