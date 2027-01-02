import {
  lookReadSentence,
  lookWakeSentence,
} from "@openbot/shared/proactivity-look-words";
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
import {
  COORDINATOR_WORDS,
  type CoordinatorWords,
  useCoordinatorWords,
} from "@/lib/inbox/design-words";
import type { ProactiveSetting } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { activityLookRun, lookWaitsOnYou } from "@/lib/tasks-list/paused-run";
import { NotReadYet, valueUnknown } from "@/lib/value-unknown";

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
  const words = useCoordinatorWords();
  // On its way: loading. Offline or asked again, as when it can't be read: each focus's last look.
  if (looks.isPending && !valueUnknown(looks))
    return (
      <PageSection title="Recent looks">
        <NotReadYet
          loading="Loading its recent looks"
          read={looks}
          rows={3}
          said="Couldn't load its recent looks. Try again in a moment."
        />
      </PageSection>
    );
  const rows =
    looks.error || looks.data === undefined
      ? lastLooks(checks)
      : looks.data.map((look) => ({
          id: look.id,
          title: lookTitle(look),
          description: lookDescription(look, words),
          waiting: lookWaitsOnYou(activityLookRun(look)),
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
              <Item data-row="recent-look" data-waiting={row.waiting} size="sm">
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
        waiting: lookWaitsOnYou(check.lastRun),
      },
    ];
  });
}

/** When it looked: what woke it is the first sentence under it. */
export function lookTitle(look: ProactivityLook): string {
  return relativeTime(look.startedAt);
}

/** What woke it, how it ended and what it read, each a whole sentence (shared/proactivity-look-words.ts). */
export function lookDescription(
  look: ProactivityLook,
  words: Pick<CoordinatorWords, "heldLook"> = COORDINATOR_WORDS,
): string {
  const { outcome } = look;
  const read = lookReadSentence(look);
  const ended = (() => {
    // Paused at its limit: its state reads running, and it waits on the person's answer.
    if (lookWaitsOnYou(activityLookRun(look)))
      return "Paused at its limit, waiting for you in Tasks.";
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
        return words.heldLook;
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
  // An event checked and not woken for says what it checked in its own sentence above.
  const woke = outcome.state === "not_woken" ? null : lookWakeSentence(look);
  return [woke, ended, read].filter(Boolean).join(" ");
}
