import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import {
  IconCalendarRepeat,
  IconChevronDown,
  IconDownload,
  IconHistory,
  IconLock,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-parts";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { BotAuditEntry } from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  type BotAuditKind,
  botAuditLogQueryOptions,
  downloadBotCompliance,
} from "@/lib/bot-audit/queries";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import {
  actorWords,
  entryWords,
  retentionWords,
  whenWords,
} from "@/lib/bot-audit/words";
import { count } from "@/lib/bot-usage/words";
import { loadFailure, loadFailureText } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { UsageFailure } from "./usage-parts";

/**
 * A Bot's Audit log, on its Activity tab in Bot Admin: who started a conversation with it or replied
 * in a shared one, the routines that started one, and every change made to it (sharing, roles,
 * settings, exports), newest first. Five, then "Show all", as the prototype shows it; filtered to
 * conversations or changes; a conversation's run opens its trace (View trace).
 *
 * ONLY THE ORGANIZATION'S ADMINS. The prototype's "Only visible to super admins": the server refuses
 * anybody else, and nobody else is offered the section, a Bot's owner and its Bot admins included.
 *
 * NEVER WHAT ANYBODY WROTE. An entry names who, when and whose conversation, never its title or its
 * first message, as Claude's audit log and Compliance API, ChatGPT's, and Copilot Studio's activity in
 * Purview keep to metadata.
 */
export function BotAuditLog({
  botId,
  onOpenTrace,
}: {
  botId: string;
  onOpenTrace: (runId: string) => void;
}) {
  const offered = useBotAdmin();
  const admin = isOrganizationAdmin(
    useQuery(currentUserQueryOptions()).data?.role,
  );
  if (!offered || !admin) return null;
  return <AuditLogSection botId={botId} onOpenTrace={onOpenTrace} />;
}

const FILTERS: readonly { kind: BotAuditKind; label: string }[] = [
  { kind: "all", label: "All" },
  { kind: "conversations", label: "Conversations" },
  { kind: "changes", label: "Changes" },
];

function AuditLogSection({
  botId,
  onOpenTrace,
}: {
  botId: string;
  onOpenTrace: (runId: string) => void;
}) {
  const [kind, setKind] = useState<BotAuditKind>("all");
  const log = useInfiniteQuery(botAuditLogQueryOptions(botId, kind));
  const first = log.data?.pages[0];
  const entries = log.data?.pages.flatMap((page) => page.entries) ?? [];
  return (
    <PageSection action={<ComplianceExport botId={botId} />} title="Audit log">
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Badge data-slot="audit-visibility" variant="warning">
          <IconLock data-icon="inline-start" />
          Only visible to super admins
        </Badge>
        <div
          aria-label="Filter audit log"
          className="ml-auto flex gap-1"
          role="radiogroup"
        >
          {FILTERS.map((filter) => (
            <Button
              aria-checked={kind === filter.kind}
              className={cn(kind === filter.kind && "bg-muted text-foreground")}
              key={filter.kind}
              onClick={() => setKind(filter.kind)}
              role="radio"
              size="sm"
              variant="ghost"
            >
              {filter.label}
            </Button>
          ))}
        </div>
      </div>
      {log.isPending ? null : log.error && !first ? (
        <div className="mt-2">
          <UsageFailure
            error={log.error}
            own="Couldn't load this Bot's audit log. Try again in a moment."
          />
        </div>
      ) : entries.length === 0 ? (
        <PageEmpty icon={IconHistory} title="Nothing yet">
          {kind === "changes"
            ? "Changes to this Bot show here: sharing, roles, settings and exports."
            : "Conversations with this Bot show here, with who started them."}
        </PageEmpty>
      ) : (
        <>
          <PageRows>
            <ol aria-label="Audit log" className="contents">
              {entries.map((entry, index) => (
                <Fragment key={entry.id}>
                  {index > 0 ? <Separator /> : null}
                  <li className="contents">
                    <AuditRow entry={entry} onOpenTrace={onOpenTrace} />
                  </li>
                </Fragment>
              ))}
            </ol>
          </PageRows>
          {log.hasNextPage ? (
            <Button
              className="mt-2 self-start px-0"
              disabled={log.isFetchingNextPage}
              onClick={() => void log.fetchNextPage()}
              size="sm"
              variant="link"
            >
              {`Show all ${count(first?.total ?? entries.length)}${first?.totalIsAtLeast ? "+" : ""}`}
            </Button>
          ) : null}
          {log.error && first ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              {loadFailure(log.error, "Couldn't load more. Try again.")}
            </p>
          ) : null}
        </>
      )}
      {first ? (
        <p className="mt-3 text-muted-foreground text-xs" data-slot="retention">
          {retentionWords(
            first.retention.auditDays,
            first.retention.conversationDays,
          )}{" "}
          What anybody wrote is never shown.
        </p>
      ) : null}
    </PageSection>
  );
}

function AuditRow({
  entry,
  onOpenTrace,
}: {
  entry: BotAuditEntry;
  onOpenTrace: (runId: string) => void;
}) {
  const routine = entry.actor.type === "routine";
  const runId = entry.runId;
  const who = actorWords(entry, useViewerId());
  return (
    // Side by side where there is room; on a phone the time and View trace go under the sentence.
    <Item
      className="flex-wrap sm:flex-nowrap"
      data-entry={entry.eventType}
      data-kind={entry.kind}
      size="sm"
    >
      <ItemMedia>
        {routine ? (
          <span className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <IconCalendarRepeat aria-hidden className="size-4" />
          </span>
        ) : (
          <PersonAvatar
            person={{ name: entry.actor.name, email: "", image: null }}
          />
        )}
      </ItemMedia>
      <ItemContent className="min-w-0 flex-1 basis-40">
        <ItemTitle className="w-full font-normal">
          <span className="min-w-0">
            <strong className="font-medium">{who}</strong> {entryWords(entry)}
          </span>
        </ItemTitle>
      </ItemContent>
      <ItemActions className="w-full shrink-0 justify-between gap-3 pl-11 sm:w-auto sm:justify-end sm:pl-0">
        <time
          className="whitespace-nowrap text-muted-foreground text-xs"
          dateTime={entry.at}
        >
          {whenWords(entry.at)}
        </time>
        {entry.kind === "conversation" && runId ? (
          <Button
            aria-label={`View trace: ${who} ${entryWords(entry)}`}
            onClick={() => onOpenTrace(runId)}
            size="sm"
            variant="outline"
          >
            View trace
          </Button>
        ) : null}
      </ItemActions>
    </Item>
  );
}

/** Export ▾ Compliance file: the audit log and what the Bot learned about each person, as a file. */
function ComplianceExport({ botId }: { botId: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await downloadBotCompliance(botId);
    } catch (error) {
      setFailed(
        loadFailureText(
          error,
          "Couldn't export the compliance file. Try again.",
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-2">
      {failed ? (
        <span className="text-destructive text-xs" role="alert">
          {failed}
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button disabled={busy} size="sm" variant="outline" />}
        >
          <IconDownload data-icon="inline-start" />
          Export
          <IconChevronDown
            className="text-muted-foreground"
            data-icon="inline-end"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem onClick={() => void run()}>
            <div className="flex flex-col gap-0.5">
              <span>Compliance file</span>
              <span className="text-muted-foreground text-xs">
                The audit log and what the Bot learned about each person.
                Downloading it is on the audit trail.
              </span>
            </div>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
