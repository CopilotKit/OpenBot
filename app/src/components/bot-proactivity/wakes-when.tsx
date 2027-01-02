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
import { useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid } from "@/lib/load-failure";
import type { ProactiveSetting } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { wakeUpLine } from "./wake-up-line";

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
  if (wakeUps.isPending)
    return (
      <NotReadYet
        className="px-3 py-2"
        loading="Loading what it wakes for"
        read={wakeUps}
        said="Couldn't load what it wakes for. Try again in a moment."
        shape="line"
      />
    );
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
        <Item data-row="wakes-when-none" size="sm">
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

function WakeUpRow({ wakeUp }: { wakeUp: EventWakeUp }) {
  const remove = useMutation(removeEventMutationOptions(queryClient));
  const readOnly = useReadOnly();
  const status = [
    wakeUp.enabled ? (readOnly ? OFF_WHILE_READ_ONLY : null) : "Off",
    wakeUp.waitingForSecret ? "Waiting for its signing secret" : null,
    wakeUp.lastWokeAt
      ? `Last woke it ${relativeTime(wakeUp.lastWokeAt)}`
      : null,
  ].filter(Boolean);
  return (
    <Item data-proactivity-setting="wakes-when" data-row="wake-up" size="sm">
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
