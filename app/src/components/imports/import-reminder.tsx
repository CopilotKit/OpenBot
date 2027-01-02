import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { importSource } from "@/components/imports/sources";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { TopBanner } from "@/components/layout/top-banner";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import type { ImportReminder } from "@/lib/api/generated/model";
import { updateImportReminderMutationOptions } from "@/lib/imports/mutations";
import { importReminderQueryOptions } from "@/lib/imports/queries";
import { loadFailure } from "@/lib/load-failure";
import { ValueUnknownLine, valueUnknown } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * THE REMINDER TO IMPORT A FRESH EXPORT.
 *
 * No assistant lets another app read a person's conversations, so a personal account stays in step
 * by importing a newer export now and then: each import adds the new conversations and brings the
 * changed ones up to date. The server says which sources are due (their last import is older than
 * `everyDays`), and OpenBot says so in a bar over every page until the person imports again or
 * turns the reminder off here. Google Takeout's scheduled exports and WhatsApp's backups remind on a
 * schedule the same way.
 */

/** "every 30 days", "every day". */
function every(days: number): string {
  return days === 1 ? "every day" : `every ${days} days`;
}

/** The reminder's switch, on the Import screen. */
export function ImportReminderSection() {
  const reminder = useQuery(importReminderQueryOptions());
  const change = useMutation(updateImportReminderMutationOptions(queryClient));
  // A first read on its way draws nothing; one that failed, waits offline or is asked again says so.
  if (reminder.isPending && !valueUnknown(reminder)) return null;
  return (
    <PageSection title="Reminder">
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Remind me to import again</ItemTitle>
            {reminder.data ? (
              <ItemDescription>
                {reminder.data.enabled
                  ? `OpenBot reminds you ${every(reminder.data.everyDays)} after an import, to bring your newest conversations over.`
                  : "OpenBot doesn't remind you."}
              </ItemDescription>
            ) : null}
            <ValueUnknownLine
              read={reminder}
              said="Couldn't load your reminder. Try again in a moment."
            />
            {change.error ? (
              <p className="text-destructive text-sm" role="alert">
                {loadFailure(
                  change.error,
                  "Couldn't change your reminder. Try again.",
                )}
              </p>
            ) : null}
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Remind me to import again"
              checked={reminder.data?.enabled ?? false}
              disabled={!reminder.data || change.isPending}
              onCheckedChange={(enabled) => change.mutate({ enabled })}
            />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}

/** "ChatGPT", "ChatGPT and Claude", "ChatGPT, Claude and Grok". */
export function namesSaid(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What the bar says for the sources that are due: how long since the oldest of them was imported,
 * never less than the reminder's own interval.
 */
export function reminderSaid(
  reminder: ImportReminder,
  now: number = Date.now(),
): string | null {
  if (!reminder.enabled || reminder.due.length === 0) return null;
  const names = namesSaid(reminder.due.map((due) => due.sourceName));
  const oldest = Math.min(
    ...reminder.due.map((due) => Date.parse(due.lastImportedAt)),
  );
  const days = Number.isFinite(oldest)
    ? Math.max(reminder.everyDays, Math.floor((now - oldest) / DAY_MS))
    : reminder.everyDays;
  return `It's been ${days} days since you imported from ${names}.`;
}

/** Where the bar would only repeat the page. */
const SAID_ON_THE_PAGE = ["/settings/import", "/settings/imports"];

/**
 * A slim bar over every page while a source is due, beside the apps-to-reconnect bar and built the
 * same way. Not on the Import screens, which are where it leads. Nothing on an OpenBot from before
 * imports, which answers the reminder with not found.
 */
export function ImportReminderBanner() {
  const { pathname } = useLocation();
  const reminder = useQuery({ ...importReminderQueryOptions(), retry: false });
  const here = SAID_ON_THE_PAGE.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
  const said = reminder.data ? reminderSaid(reminder.data) : null;
  if (here || !said) return null;
  // One source due, with a screen of its own: straight to it. Otherwise the list of sources.
  const only =
    reminder.data?.due.length === 1 && importSource(reminder.data.due[0].source)
      ? reminder.data.due[0]
      : null;
  return (
    <TopBanner
      aria-label="Import reminder"
      className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      <p className="text-foreground">{said}</p>
      <Button
        // Foreground, not the link variant's primary, which is a mid grey on the dark bar.
        className="px-0 text-foreground underline"
        render={
          only ? (
            <Link
              params={{ source: only.source }}
              to="/settings/import/$source"
            />
          ) : (
            <Link to="/settings/import" />
          )
        }
        size="sm"
        variant="link"
      >
        Import again
      </Button>
    </TopBanner>
  );
}
