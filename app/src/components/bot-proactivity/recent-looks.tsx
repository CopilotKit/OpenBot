import { eventWords } from "@openbot/shared/event-name";
import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { lastCheckInLine } from "@/components/suggestions/proactive-panel";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  botLooksQueryOptions,
  type ProactivityLook,
} from "@/lib/bot-proactivity/queries";
import type { ProactiveSetting } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";

/**
 * Recent looks: this Bot's slice of the proactivity activity log, newest first, as Notion lists an
 * agent's runs under its Activity: when, what woke it, what it read and how it ended, with the app
 * events it checked and did not wake for. Where the server keeps no log yet, each focus's last look.
 */
export function RecentLooks({
  agent,
  checks,
}: {
  agent: AgentProfile;
  checks: readonly ProactiveSetting[];
}) {
  const looks = useQuery(botLooksQueryOptions(agent.id));
  if (looks.isPending) return null;
  const rows = looks.error
    ? lastLooks(checks)
    : looks.data.map((look) => ({
        id: look.id,
        title: lookTitle(look),
        description: lookDescription(look),
      }));
  return (
    <PageSection title="Recent looks">
      {rows.length === 0 ? (
        <p className="mt-2 text-muted-foreground text-sm">
          It hasn't looked yet.
        </p>
      ) : (
        <PageRows>
          {rows.map((row, index) => (
            <Fragment key={row.id}>
              {index > 0 ? <Separator /> : null}
              <Item data-row="recent-look" size="sm">
                <ItemContent>
                  <ItemTitle>{row.title}</ItemTitle>
                  <ItemDescription className="line-clamp-2">
                    {row.description}
                  </ItemDescription>
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** Where the activity log can't be read: each focus's last look, from the check itself. */
function lastLooks(checks: readonly ProactiveSetting[]) {
  return checks.flatMap((check) => {
    const line = lastCheckInLine(check.lastRun);
    if (!check.lastRun || !line) return [];
    return [
      {
        id: check.id,
        title: check.subject || "Everything it can read",
        description: line,
      },
    ];
  });
}

/** What woke a look, in a few words. A kind this app doesn't know yet reads as a look. */
function wokeBy(look: ProactivityLook): string {
  switch (look.wake.source) {
    case "schedule":
      return "On its schedule";
    case "brief":
      return "For your morning brief";
    case "event":
      // "A new email arrives in Gmail": the words name the app. A server that sends the event's
      // identifier ("issue_comment.created") has it put in words here, never shown as it stands.
      return look.wake.event
        ? eventWords(look.wake.event.app, look.wake.event.name)
        : "An app event";
    case "bot_report":
      return "A Bot reported";
    case "in_flight":
      return "Something in flight changed";
    case "run_now":
      return "Run now";
    default:
      return "A look";
  }
}

export function lookTitle(look: ProactivityLook): string {
  return `${wokeBy(look)} · ${relativeTime(look.startedAt)}`;
}

/** How a look ended and what it read, in one line. */
export function lookDescription(look: ProactivityLook): string {
  const { outcome, reads } = look;
  const read =
    reads.apps.length > 0
      ? `Read ${reads.apps.map((app) => app.app).join(", ")}.`
      : null;
  const ended = (() => {
    switch (outcome.state) {
      case "running":
        return "Looking now.";
      case "quiet":
        return "Nothing needed you.";
      case "raised":
        return outcome.raised === 1
          ? "Raised 1 thing."
          : `Raised ${outcome.raised} things.`;
      case "held_back":
        return "Your Chief of Staff held back what it found.";
      case "skipped":
        return outcome.why ?? "Skipped.";
      case "failed":
        return outcome.why ?? "Couldn't finish.";
      case "not_woken":
        return look.wake.event?.summary
          ? `Checked "${look.wake.event.summary}". Not woken: ${outcome.why ?? "it didn't match."}`
          : `Checked an event. Not woken: ${outcome.why ?? "it didn't match."}`;
      default:
        return outcome.why ?? "";
    }
  })();
  return [ended, read].filter(Boolean).join(" ");
}
