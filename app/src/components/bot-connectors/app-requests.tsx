import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  approveBotAppRequestMutationOptions,
  declineBotAppRequestMutationOptions,
} from "@/lib/bot-app-requests/mutations";
import {
  type BotAppRequestGroup,
  type BotAppRequestInbox,
  botAppRequestsQueryOptions,
} from "@/lib/bot-app-requests/queries";
import {
  groupKey,
  handledInWords,
  whoAsked,
  whyAsked,
} from "@/lib/bot-app-requests/words";
import { ClientError } from "@/lib/client";
import { failureOf, failureSaid, loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

/** The most a decline's note may say, as the API holds it. */
export const NOTE_MAX = 500;

/** The section's sentence, the same wherever requests are listed. */
export const REQUESTS_DESCRIPTION =
  "People ask for connectors from chat. Bot admins review requests here.";

/** "3 waiting", muted as a section's count is, beside the section's title. Nothing while none wait. */
export function WaitingCount({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      className="text-muted-foreground text-sm tabular-nums"
      data-slot="requests-waiting"
    >
      {count} waiting
    </span>
  );
}

/**
 * A Bot's app requests, on its Connectors tab under the connectors (Bot admin): what people asked
 * for from chat, one row per app, for the Bot's owner, a Bot admin or an organization admin to
 * approve or decline. The tab draws it only for somebody who may manage the Bot; anybody else the
 * server refuses, and a refusal draws nothing here.
 */
export function BotAppRequestsSection({ botId }: { botId: string }) {
  const inbox = useQuery(botAppRequestsQueryOptions(botId));
  if (inbox.isPending) return null;
  if (inbox.error) {
    // Not theirs to review (a role changed while the tab was open): nothing to show.
    if (inbox.error instanceof ClientError && inbox.error.status === 403)
      return null;
    return (
      <PageSection title="Connector requests">
        <p className="mt-2 text-destructive text-sm" role="alert">
          {loadFailure(
            inbox.error,
            "Couldn't load this Bot's connector requests.",
          )}
        </p>
      </PageSection>
    );
  }
  return (
    <PageSection
      action={<WaitingCount count={inbox.data.waitingTotal} />}
      description={REQUESTS_DESCRIPTION}
      id="requests"
      title="Connector requests"
    >
      <RequestRows inbox={inbox.data} />
    </PageSection>
  );
}

/**
 * App requests as rows, the same on a Bot's Connectors tab and on Bot admin's home: one row per app
 * on a Bot, with everybody who asked, then one line for what was decided lately.
 *
 * Each waiting row is the app's mark and name, what the first person who asked said in quotes, who
 * asked and when, then Decline and Approve. Approve is the server's to allow (`canApprove`, only an
 * organization admin): for anybody else it stays, disabled, with the server's sentence why as its
 * tooltip and its description, so a Bot admin knows who to ask. Decline opens a note in place.
 */
export function RequestRows({
  inbox,
  withBot = false,
}: {
  inbox: BotAppRequestInbox;
  /** Name each row's Bot, linked to its Connectors tab: Bot admin's home lists every Bot's. */
  withBot?: boolean;
}) {
  return (
    <>
      <PageRows>
        {inbox.waiting.length === 0 ? (
          <Item data-row="requests-empty" size="sm">
            <ItemContent>
              <ItemDescription>No requests waiting.</ItemDescription>
            </ItemContent>
          </Item>
        ) : (
          inbox.waiting.map((group, index) => (
            <Fragment key={groupKey(group)}>
              {index > 0 ? <Separator /> : null}
              <RequestRow group={group} withBot={withBot} />
            </Fragment>
          ))
        )}
      </PageRows>
      <HandledLines groups={inbox.handled} />
    </>
  );
}

/** The app's mark on its tile, or its initial. */
function AppTile({ group }: { group: BotAppRequestGroup }) {
  return (
    <ItemMedia variant="icon">
      <PluginLogo appId={group.appId} logo={group.logo} name={group.appTitle} />
    </ItemMedia>
  );
}

/** The Bot a row is about, as its orb and name, opening its Connectors tab. */
function BotLink({ bot }: { bot: BotAppRequestGroup["bot"] }) {
  const roster = useQuery(agentListQueryOptions());
  const seed =
    roster.data?.find((agent) => agent.id === bot.id)?.avatarSeed ?? null;
  const finish = roster.data?.find((agent) => agent.id === bot.id)?.finish;
  return (
    <Link
      className="flex w-fit items-center gap-1.5 text-muted-foreground text-xs hover:text-foreground"
      data-bot={bot.id}
      params={{ agentId: bot.id }}
      to="/bots/$agentId/connectors"
    >
      {/* The name beside it says who; the orb is the Bot's look. */}
      <span aria-hidden className="flex">
        <BotOrb finish={finish} name={bot.name} seed={seed} size={16} />
      </span>
      {bot.name}
    </Link>
  );
}

function RequestRow({
  group,
  withBot,
}: {
  group: BotAppRequestGroup;
  withBot: boolean;
}) {
  const approve = useMutation(approveBotAppRequestMutationOptions(queryClient));
  const decline = useMutation(declineBotAppRequestMutationOptions(queryClient));
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const ids = useId();
  const refusalId = `${ids}-refusal`;
  const noteId = `${ids}-note`;
  const busy = approve.isPending || decline.isPending;
  const error = approve.error ?? decline.error;
  const why = whyAsked(group);
  const decide = { botId: group.bot.id, appId: group.appId, kind: group.kind };
  const refusal = group.canApprove ? null : group.approveRefusal;

  const approveButton = (
    <Button
      aria-describedby={refusal ? refusalId : undefined}
      // Focusable while it can't be pressed, so the keyboard reaches the sentence saying why.
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      disabled={busy || !group.canApprove}
      focusableWhenDisabled={!group.canApprove}
      onClick={() => {
        decline.reset();
        approve.mutate(decide);
      }}
      size="sm"
    >
      {approve.isPending ? "Approving…" : "Approve"}
    </Button>
  );

  return (
    <Item
      data-app={group.appId}
      data-request={groupKey(group)}
      data-urgent={group.urgent || undefined}
      size="sm"
    >
      <AppTile group={group} />
      <ItemContent>
        {withBot ? <BotLink bot={group.bot} /> : null}
        <ItemTitle>
          {group.appTitle}
          {group.urgent ? <Badge variant="warning">Urgent</Badge> : null}
        </ItemTitle>
        {why ? (
          <ItemDescription className="line-clamp-none break-words">
            “{why}”
          </ItemDescription>
        ) : null}
        <p className="text-muted-foreground text-xs" data-slot="requesters">
          {whoAsked(group)} · {relativeTime(group.askedAt)}
        </p>
      </ItemContent>
      <ItemActions className="flex-wrap justify-end">
        {group.canDecline ? (
          <Button
            aria-controls={declining ? noteId : undefined}
            aria-expanded={declining}
            disabled={busy}
            onClick={() => {
              approve.reset();
              setDeclining((was) => !was);
            }}
            size="sm"
            variant="outline"
          >
            Decline
          </Button>
        ) : null}
        {refusal ? (
          <Tooltip>
            <TooltipTrigger render={approveButton} />
            <TooltipContent>{refusal}</TooltipContent>
          </Tooltip>
        ) : (
          approveButton
        )}
        {refusal ? (
          <span className="sr-only" id={refusalId}>
            {refusal}
          </span>
        ) : null}
      </ItemActions>
      {declining ? (
        <ItemFooter className="flex-col items-stretch gap-2 pt-1">
          <label className="text-sm" htmlFor={noteId}>
            Note for the people who asked (optional)
          </label>
          <Textarea
            id={noteId}
            maxLength={NOTE_MAX}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Say why, or what to use instead."
            rows={2}
            value={note}
          />
          <div className="flex justify-end gap-2">
            <Button
              disabled={busy}
              onClick={() => setDeclining(false)}
              size="sm"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                decline.mutate(
                  { ...decide, note },
                  {
                    onSuccess: () => setDeclining(false),
                  },
                )
              }
              size="sm"
              variant="destructive"
            >
              {decline.isPending ? "Declining…" : "Decline"}
            </Button>
          </div>
        </ItemFooter>
      ) : null}
      {error ? (
        <ItemFooter>
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(failureOf(error, "Couldn't save. Try again."))}
          </p>
        </ItemFooter>
      ) : null}
    </Item>
  );
}

/**
 * What was decided lately, under the waiting rows: "Salesforce approved and added", "Notion
 * declined, Dev was told", each with the note the people who asked were given, where there was one.
 *
 * ONE LINE EACH, NOT JOINED WITH " · " AS THE PROTOTYPE DRAWS THEM. Found in the first look at 390px
 * (16 Dec 2026): joined, a decision wrapped onto the next line starting with its dot, and a note sat
 * under whichever decision it fell beside. One line each keeps a note under its own decision.
 */
function HandledLines({ groups }: { groups: BotAppRequestGroup[] }) {
  if (groups.length === 0) return null;
  return (
    <ul
      aria-label="Decided lately"
      className="mt-3 flex flex-col gap-1.5 px-4 text-muted-foreground text-xs"
      data-slot="requests-handled"
    >
      {groups.map((group) => {
        const note = group.decisionNote?.trim();
        return (
          <li
            className="flex flex-col gap-0.5"
            data-app={group.appId}
            data-status={group.status}
            data-told={group.requestersTold || undefined}
            key={groupKey(group)}
          >
            <span>{handledInWords(group)}</span>
            {note ? (
              <span className="italic" data-slot="decision-note">
                “{note}”
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
