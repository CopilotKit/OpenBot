import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import { removeEventMutationOptions } from "@/lib/bot-proactivity/mutations";
import {
  botEventWakeUpsQueryOptions,
  type EventWakeUp,
} from "@/lib/bot-proactivity/queries";
import { useEventWakeUps } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import type { ProactiveSetting } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

/**
 * Wakes when: one row per app event that wakes the Bot between its scheduled looks, as Grok Bot lists
 * a routine's triggers: "A new email arrives in Gmail · only if it's a customer complaint". Drawn
 * inside When it looks, under Schedule, only where this OpenBot offers event wake-ups.
 */
export function WakesWhenRows({
  agent,
  checks,
}: {
  agent: AgentProfile;
  checks: readonly ProactiveSetting[];
}) {
  const offered = useEventWakeUps();
  const wakeUps = useQuery({
    ...botEventWakeUpsQueryOptions(checks.map((check) => check.id)),
    enabled: offered && checks.length > 0,
  });
  if (!offered || checks.length === 0) return null;
  if (wakeUps.isPending) return null;
  if (wakeUps.error)
    return (
      <>
        <Separator />
        <p className="px-3 py-2 text-destructive text-sm" role="alert">
          {failureSaid(wakeUps.error)}
        </p>
      </>
    );
  if (wakeUps.data.length === 0)
    return (
      <>
        <Separator />
        <Item data-slot="wakes-when-none" size="sm">
          <ItemContent>
            <ItemTitle>Wakes when</ItemTitle>
            <ItemDescription>
              Nothing wakes it between looks. Add event to have an email, a
              message or an update wake {agent.name}.
            </ItemDescription>
          </ItemContent>
        </Item>
      </>
    );
  return (
    <>
      {wakeUps.data.map((wakeUp) => (
        <Fragment key={wakeUp.id}>
          <Separator />
          <WakeUpRow wakeUp={wakeUp} />
        </Fragment>
      ))}
    </>
  );
}

/** The event in plain words, then its condition, as one line: "A Gmail arrives · only if …". */
export function wakeUpLine(
  wakeUp: Pick<EventWakeUp, "eventName" | "condition">,
) {
  const condition = wakeUp.condition?.trim().replace(/\.$/, "");
  if (!condition) return wakeUp.eventName;
  const lowered = condition.charAt(0).toLowerCase() + condition.slice(1);
  return `${wakeUp.eventName} · ${lowered.startsWith("only") ? lowered : `only if ${lowered}`}`;
}

function WakeUpRow({ wakeUp }: { wakeUp: EventWakeUp }) {
  const remove = useMutation(removeEventMutationOptions(queryClient));
  const status = [
    wakeUp.enabled ? null : "Off",
    wakeUp.waitingForSecret ? "Waiting for its signing secret" : null,
    wakeUp.lastWokeAt
      ? `Last woke it ${relativeTime(wakeUp.lastWokeAt)}`
      : null,
  ].filter(Boolean);
  return (
    <Item data-proactivity-setting="wakes-when" data-slot="wake-up" size="sm">
      <ItemContent>
        <ItemTitle className="line-clamp-2">{wakeUpLine(wakeUp)}</ItemTitle>
        <ItemDescription>
          {remove.error
            ? failureSaid(remove.error)
            : status.length > 0
              ? status.join(" · ")
              : "Wakes it when this happens"}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          aria-label={`Stop waking on ${wakeUp.eventName}`}
          disabled={remove.isPending}
          onClick={() =>
            remove.mutate({ checkInId: wakeUp.checkInId, id: wakeUp.id })
          }
          size="icon-sm"
          variant="ghost"
        >
          <IconX />
        </Button>
      </ItemActions>
    </Item>
  );
}
