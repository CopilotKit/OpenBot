import { IconBrain } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { CardRows } from "./admin-card-parts";
import { syncWords } from "./manage-memory-card";
import { useAskedBot } from "./bot-card-frame";
import { type SettingsToolCardProps, spokenName } from "./registry";
import { SettingsReadCard } from "./settings-read-card";
import {
  counted,
  dayOf,
  isObject,
  Labelled,
  SwitchLook,
  screenLinkOf,
  text,
} from "./skills-card-parts";

/**
 * `get_my_memories`: what the person's Bots remember about them, as the Memory page lists it. Each
 * memory is its fact, where it came from and when, with "Needs review" where it waits on them, and
 * its switch. Then the app sources that read facts in, each with the Bot that reads it.
 */

type Listed = {
  id: string;
  content: string;
  enabled: boolean;
  reviewState: string;
  source: string | null;
  updatedAt: string;
};

type SourceListed = {
  id: string;
  title: string;
  botName: string | null;
  enabled: boolean;
  syncStatus: string;
  lastSyncAt: string | null;
};

/** Memories drawn in the card; the Memory page has them all. */
const SHOWN = 6;

function memoriesOf(value: unknown): Listed[] {
  return (Array.isArray(value) ? value : []).flatMap((one): Listed[] =>
    isObject(one) && text(one.content)
      ? [
          {
            id: text(one.id) || text(one.content),
            content: text(one.content),
            enabled: one.enabled !== false,
            reviewState: text(one.reviewState),
            source: text(one.source) || null,
            updatedAt: text(one.updatedAt),
          },
        ]
      : [],
  );
}

function sourcesOf(value: unknown): SourceListed[] {
  return (Array.isArray(value) ? value : []).flatMap((one): SourceListed[] =>
    isObject(one) && text(one.title)
      ? [
          {
            id: text(one.id) || text(one.title),
            title: text(one.title),
            botName: text(one.botName) || null,
            enabled: one.enabled !== false,
            syncStatus: text(one.syncStatus),
            lastSyncAt: text(one.lastSyncAt) || null,
          },
        ]
      : [],
  );
}

function MemoryListRow({ memory }: { memory: Listed }) {
  const day = memory.updatedAt ? dayOf(memory.updatedAt) : null;
  const line = [
    memory.source ? `From ${memory.source}` : "Added by you",
    day,
    memory.enabled ? null : "Turned off",
  ]
    .filter(Boolean)
    .join(" · ");
  const needsReview = memory.enabled && memory.reviewState === "unreviewed";
  return (
    <Item data-memory={memory.id} size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-3 w-auto whitespace-pre-wrap break-words">
          {memory.content}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {line}
          {needsReview ? (
            <Badge className="ml-1.5" variant="warning">
              Needs review
            </Badge>
          ) : null}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <SwitchLook on={memory.enabled} />
      </ItemActions>
    </Item>
  );
}

/**
 * The line under the title: how many, and which Bot or search the read was for.
 *
 * FOUND IN THE V4 END-TO-END RUN: a Bot checking each of its Bots' memory sources drew five cards
 * that each read "Your memory: No memories yet." over the same empty state, so they looked like one
 * read repeated. Each says which Bot it was read for, or what it searched for, and the count is said
 * once, never again as the empty state below it.
 */
function captionOf({
  total,
  waiting,
  sources,
  bot,
  search,
}: {
  total: number;
  waiting: number;
  sources: number;
  bot: string | undefined;
  search: string | undefined;
}): string {
  const counts = [
    total > 0 ? counted(total, "memory", "memories") : null,
    waiting > 0 ? `${waiting} waiting for your review` : null,
    sources > 0
      ? counted(sources, "connector source", "connector sources")
      : null,
  ].filter(Boolean);
  const scope = [
    search ? `Memories with “${search}”` : null,
    bot ? `What ${bot} could learn from` : null,
  ].filter(Boolean);
  const lines = [
    counts.length > 0 ? `${counts.join(", ")}.` : null,
    scope.length > 0 ? `${scope.join(", and ")}.` : null,
  ].filter(Boolean);
  return lines.length > 0
    ? lines.join(" ")
    : "What your Bots remember about you.";
}

export function GetMyMemoriesCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const asked = useAskedBot(args);
  const search = spokenName(args.search);
  const memories = memoriesOf(output?.memories);
  const sources = sourcesOf(output?.sources);
  const total =
    typeof output?.total === "number" ? output.total : memories.length;
  const waiting = memories.filter(
    (memory) => memory.enabled && memory.reviewState === "unreviewed",
  ).length;
  const canAdd = (
    Array.isArray(output?.sourceActions) ? output.sourceActions : []
  ).flatMap((one) =>
    isObject(one) && text(one.title) ? [text(one.title)] : [],
  );
  const shown = memories.slice(0, SHOWN);
  const link = screenLinkOf(output?.screens) ?? {
    to: "/memory",
    label: "Open Memory",
  };
  return (
    <SettingsReadCard
      caption={captionOf({
        total,
        waiting,
        sources: sources.length,
        bot: asked?.name ?? spokenName(args.botId),
        search,
      })}
      icon={IconBrain}
      link={link}
      state={state}
      title="Your memory"
      {...(reason ? { reason } : {})}
    >
      {shown.length > 0 ? (
        <Labelled label="Memories">
          <CardRows>
            {shown.map((memory, index) => (
              <div key={memory.id}>
                {index > 0 ? <Separator /> : null}
                <MemoryListRow memory={memory} />
              </div>
            ))}
            {total > shown.length ? (
              <>
                <Separator />
                <p className="px-3 py-2.5 text-muted-foreground text-xs">
                  And {total - shown.length} more on the Memory page.
                </p>
              </>
            ) : null}
          </CardRows>
        </Labelled>
      ) : state === "done" ? (
        <p className="text-muted-foreground text-sm">
          No memories yet. They appear as your Bots learn, or you can add one on
          the Memory page.
        </p>
      ) : null}
      {sources.length > 0 ? (
        <Labelled label="Connector sources">
          <CardRows>
            {sources.map((source, index) => (
              <div key={source.id}>
                {index > 0 ? <Separator /> : null}
                <Item data-source={source.title} size="sm">
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-auto min-w-0">
                      <span className="truncate">{source.title}</span>
                    </ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {syncWords(source)}
                    </ItemDescription>
                    {source.botName ? (
                      <p className="text-muted-foreground text-xs">
                        Read by {source.botName}
                      </p>
                    ) : null}
                  </ItemContent>
                  <ItemActions>
                    <SwitchLook on={source.enabled} />
                  </ItemActions>
                </Item>
              </div>
            ))}
          </CardRows>
        </Labelled>
      ) : null}
      {canAdd.length > 0 ? (
        <p className="text-muted-foreground text-xs" data-can-add>
          Sources you can add: {canAdd.join(", ")}.
        </p>
      ) : null}
    </SettingsReadCard>
  );
}
