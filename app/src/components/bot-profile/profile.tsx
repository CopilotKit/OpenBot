import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { BotNeedsYou } from "@/components/needs-you/board";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
import { NotificationsOfferRow } from "@/components/notifications/notifications-offer-row";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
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
import { Switch } from "@/components/ui/switch";
import type { AgentProfile } from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { SHARED_BOT_LINE } from "@/lib/app-access/restriction";
import {
  setBotNotifyMutationOptions,
  setBotPausedMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  type BotNotify,
  botLifecycleQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { BotActivityRow } from "./activity";
import { BotPausedBanner } from "./pause-banner";
import { BotRoutinesSummary } from "./routines-summary";

const NOTIFY_LABEL: Record<BotNotify, string> = {
  all: "Everything",
  needs_input: "Only when it needs me",
  none: "Nothing (badges only)",
};

/** The top of a Bot's page: its orb, what it is for and what it does, and whose it is. */
export function BotProfileHeader({
  agent,
}: {
  agent: Pick<
    AgentProfile,
    "name" | "title" | "roleDescription" | "avatarSeed" | "finish"
  > &
    Partial<Pick<AgentProfile, "mine" | "ownerless">>;
}) {
  const team =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "team";
  /*
   * WHOSE IT IS, in the team edition: the person's own, or one nobody owns that everyone in the
   * organization uses, which only an admin gives apps. FOUND IN DOGFOODING: a member asked his
   * organization's shared assistant for an app, not knowing it wasn't his, or why that mattered.
   */
  const whose = !team
    ? null
    : agent.ownerless === true
      ? `${SHARED_BOT_LINE}.`
      : agent.mine === true
        ? "Your Bot."
        : null;
  return (
    <div className="mt-6 flex items-center gap-3">
      <AbstractAvatar
        finish={agent.finish}
        name={agent.name}
        seed={agent.avatarSeed}
        size={40}
      />
      <div className="min-w-0">
        {/* Up to three lines, so a phone shows the whole of a subtitle like the starter's. */}
        {agent.title && (
          <p className="line-clamp-3 text-pretty font-medium">
            {shownSubtitle(agent.title)}
          </p>
        )}
        <p className="line-clamp-2 text-muted-foreground text-sm">
          {agent.roleDescription}
        </p>
        {whose ? (
          <p className="text-muted-foreground text-sm" data-testid="bot-whose">
            {whose}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A Bot's own page: what it needs from you, its state for you, what it is doing, the tasks you marked
 * done this week, its settings, and what can be done to it.
 */
export function BotProfile({
  agent,
  header = true,
  lead,
  settings,
  manage,
}: {
  agent: AgentProfile;
  /** Whether to draw the Bot's orb and lines at the top: Bot Admin draws its own above its tabs. */
  header?: boolean;
  /** What comes after what it needs from you and before For you: Bot Admin's setup rows. */
  lead?: React.ReactNode;
  /** The Bot's settings rows, where a page draws them here; the Bot page puts them on its Settings tab. */
  settings?: React.ReactNode;
  /** Pin, hide, duplicate, reset, delete. */
  manage?: React.ReactNode;
}) {
  const lifecycle = useQuery(botLifecycleQueryOptions(agent.id));
  const { done } = useNeedsYou(agent.id);
  const pause = useMutation(setBotPausedMutationOptions(queryClient));
  const notify = useMutation(setBotNotifyMutationOptions(queryClient));
  // The last refusal of either: pressing one clears what the other said.
  const refused = pause.error ?? notify.error;

  return (
    <>
      {header ? (
        <>
          <BotProfileHeader agent={agent} />
          <div className="mt-4">
            <BotPausedBanner agentId={agent.id} />
          </div>
        </>
      ) : (
        /*
         * Under a page's own header (Bot admin's), no wrapper: an empty one took the page's 32px
         * under its tabs, and the first section added its own 48px on top, a gap of 80px.
         */
        <BotPausedBanner agentId={agent.id} />
      )}

      {/* Its questions and approvals, its tasks, and what its check-ins found, in one card. */}
      <BotNeedsYou agentId={agent.id} />

      {lead}

      <PageSection title="For you">
        {/* Whether this Bot's Shared-app calls are being refused right now, with the button that
            asks an administrator. About its present reach, so it lives here, not only where
            publishing happens. */}
        {agent.canManage ? (
          <SharedAppNotice botId={agent.id} reason="publish" />
        ) : null}
        {lifecycle.isPending ? null : lifecycle.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              lifecycle.error,
              "Couldn't load this Bot's settings. Try again in a moment.",
            )}
          </p>
        ) : (
          <>
            {/*
             * Active and Notifications show the pressed value at once and go back when the server
             * refuses: this says why, in the server's own words.
             */}
            {refused ? (
              <p className="mt-4 text-destructive text-sm" role="alert">
                {failureSaid(refused)}
              </p>
            ) : null}
            <PageRows>
              <Item size="sm">
                <ItemContent>
                  {/* On means working, the way a responsibility's Active switch reads: titled "Paused",
                    the row showed the word "Paused" beside a switch that was off for a running Bot. */}
                  <ItemTitle>Active</ItemTitle>
                  <ItemDescription>
                    {lifecycle.data.paused
                      ? "Paused. Nothing runs for you until you turn it back on."
                      : "Works on its goals, routines, hand-offs and follow-ups for you."}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label="Active"
                    checked={!lifecycle.data.paused}
                    disabled={pause.isPending}
                    onCheckedChange={(active) => {
                      if (notify.isError) notify.reset();
                      pause.mutate({ agentId: agent.id, paused: !active });
                    }}
                  />
                </ItemActions>
              </Item>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Notifications</ItemTitle>
                  <ItemDescription>
                    {NOTIFY_LABEL[lifecycle.data.notify]}. Sidebar badges always
                    show.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Select
                    disabled={notify.isPending}
                    // The label map, so the closed trigger says "Everything" rather than the raw value.
                    items={NOTIFY_LABEL}
                    onValueChange={(next) => {
                      if (next === lifecycle.data.notify) return;
                      // Only a refusal is cleared: a write still out keeps its control waiting.
                      if (pause.isError) pause.reset();
                      notify.mutate({
                        agentId: agent.id,
                        notify: next as BotNotify,
                      });
                    }}
                    value={lifecycle.data.notify}
                  >
                    <SelectTrigger aria-label="Notifications">
                      <SelectValue />
                    </SelectTrigger>
                    {/* Below the control and level with its right edge, as wide as the longest label.
                      Laid over the trigger at its width, "Only when it needs me" was cut off and the
                      list ran past the card's edge. */}
                    <SelectContent
                      align="end"
                      alignItemWithTrigger={false}
                      className="w-max min-w-(--anchor-width)"
                    >
                      {(Object.keys(NOTIFY_LABEL) as BotNotify[]).map(
                        (value) => (
                          <SelectItem key={value} value={value}>
                            {NOTIFY_LABEL[value]}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </ItemActions>
              </Item>
              {/*
               * Browser notifications, until they are on: the same one press as the offer in a
               * conversation and Settings' switch, which all read one state, so a yes anywhere shows here.
               */}
              <NotificationsOfferRow />
              <Separator />
              <Item
                render={<Link to="/channel/new" search={{ agent: agent.id }} />}
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>Message {agent.name}</ItemTitle>
                  <ItemDescription>Start a conversation.</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
              <BotActivityRow agentId={agent.id} />
            </PageRows>
          </>
        )}
      </PageSection>

      <BotRoutinesSummary agentId={agent.id} />
      <DoneTasks done={done} />
      {settings}
      {manage}
    </>
  );
}
