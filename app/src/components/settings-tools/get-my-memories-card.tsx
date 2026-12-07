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
import type { SettingsToolCardProps } from "./registry";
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

export function GetMyMemoriesCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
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
      caption={
        total === 0
          ? "No memories yet."
          : [
              counted(total, "memory", "memories"),
              waiting > 0 ? `${waiting} waiting for your review` : null,
              sources.length > 0
                ? counted(sources.length, "app source", "app sources")
                : null,
            ]
              .filter(Boolean)
              .join(", ")
              .concat(".")
      }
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
        <Labelled label="App sources">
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
