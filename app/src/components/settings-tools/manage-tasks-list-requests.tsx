import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentType } from "react";
import { Fragment } from "react";
import {
  IconClock,
  IconCornerDownLeft,
  IconMessage,
  IconPlayerPause,
  IconShieldCheck,
} from "@/components/icons";
import { TASKS_TAB } from "@/components/tasks-list/parts";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { CardLabel, CardRows } from "./admin-card-parts";
import { NothingListed } from "./organization-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_tasks_list`'s requests, drawn: what the person's Bots are waiting on them for, the same
 * requests the decision dock shows above the message box. A read lists them as the dock does, the
 * waiting first and then a Later part; Put off and Bring back are the dock's Later and Bring back,
 * asked of a Bot. Answering a request is never a Bot's: the card opens the conversation it waits in.
 *
 * Everything comes from the tool's structured answer, so the card reads the same live and after a
 * reload. Stacked for the chat column.
 */

type IconLike = ComponentType<{ className?: string }>;

/** A request as the tool reads it out. */
export type RequestNow = {
  id: string;
  kind: string;
  botId: string;
  conversationId: string;
  subject: string;
  message: string;
  later: boolean;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** A request from the tool's answer, read tolerantly: a field this app doesn't know is ignored. */
export function requestOf(value: unknown): RequestNow | null {
  if (!isObject(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    kind: text(value.kind),
    botId: text(value.botId),
    conversationId: text(value.conversationId),
    subject: text(value.subject),
    message: text(value.message),
    // Later is a moment on the server; any value there means it is put off.
    later: Boolean(value.later),
  };
}

function requestsOf(value: unknown): RequestNow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((one) => {
    const request = requestOf(one);
    return request ? [request] : [];
  });
}

/** The mark a request carries in the dock (request-card.tsx's `RequestMark`). */
function markOf(kind: string): IconLike {
  if (kind === "approval") return IconShieldCheck;
  if (kind === "run_limit") return IconPlayerPause;
  return IconMessage;
}

/** What each change asks for before it has an answer, and its mark: the dock's own button. */
export const REQUEST_ACTIONS: Record<
  string,
  { icon: IconLike; asked: string }
> = {
  put_off_request: { icon: IconClock, asked: "Put a request off until later" },
  bring_back_request: {
    icon: IconCornerDownLeft,
    asked: "Bring a request back",
  },
};

export const isRequestRead = (action: string) => action === "read_requests";

/** At most this many rows a part; the rest wait in their conversations. */
const SHOWN = 5;

export function RequestsReadCard({
  output,
  state,
  reason,
}: {
  output: Record<string, unknown> | null;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const requests = requestsOf(output?.requests);
  const waiting = requests.filter((one) => !one.later);
  const later = requests.filter((one) => one.later);
  const laterCount =
    typeof output?.later === "number" ? output.later : later.length;
  const waitingCount = waiting.length;
  return (
    <SettingsReadCard
      caption={
        state === "done"
          ? [
              waitingCount === 0
                ? "Nothing waiting on you"
                : `${waitingCount} waiting on you`,
              laterCount > 0 ? `${laterCount} for later` : null,
            ]
              .filter(Boolean)
              .join(" · ")
          : undefined
      }
      icon={IconShieldCheck}
      // The Tasks tab lists them too, under Needs you, beside every other Bot's.
      link={{ to: TASKS_TAB, label: "Open Tasks" }}
      state={state}
      title="Requests from your Bots"
      {...(reason ? { reason } : {})}
    >
      {requests.length === 0 ? (
        <NothingListed>No Bot is waiting on you.</NothingListed>
      ) : (
        [
          { title: "Waiting", rows: waiting },
          { title: "Later", rows: later },
        ].map((part) =>
          part.rows.length === 0 ? null : (
            <section aria-label={part.title} key={part.title}>
              <CardLabel>
                {part.title}{" "}
                <span className="tabular-nums">{part.rows.length}</span>
              </CardLabel>
              <CardRows>
                {part.rows.slice(0, SHOWN).map((request, index) => (
                  <Fragment key={request.id}>
                    {index > 0 ? <Separator /> : null}
                    <RequestRow request={request} />
                  </Fragment>
                ))}
                {part.rows.length > SHOWN ? (
                  <>
                    <Separator />
                    <p className="px-3 py-2.5 text-muted-foreground text-xs">
                      And {part.rows.length - SHOWN} more, each above the
                      message box in its conversation.
                    </p>
                  </>
                ) : null}
              </CardRows>
            </section>
          ),
        )
      )}
    </SettingsReadCard>
  );
}

/** The request after Put off or Bring back, as the dock now shows it. */
export function RequestStanding({ request }: { request: RequestNow }) {
  return (
    <div data-request-now={request.id}>
      <CardLabel>Where it stands</CardLabel>
      <CardRows>
        <RequestRow request={request} />
      </CardRows>
    </div>
  );
}

function RequestRow({ request }: { request: RequestNow }) {
  const roster = useQuery(agentListQueryOptions());
  const bot = roster.data?.find((one) => one.id === request.botId)?.name;
  const Mark = markOf(request.kind);
  return (
    <Item
      data-request={request.id}
      data-request-state={request.later ? "later" : "waiting"}
      size="sm"
    >
      <ItemMedia variant="icon">
        <Mark />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-2 w-auto [overflow-wrap:anywhere]">
          {request.subject}
        </ItemTitle>
        <ItemDescription className="flex items-center gap-1">
          {request.later ? (
            <IconClock aria-hidden className="size-3.5" />
          ) : null}
          {[request.later ? "Later" : "Waiting", bot]
            .filter(Boolean)
            .join(" · ")}
        </ItemDescription>
      </ItemContent>
      {request.conversationId ? (
        <ItemActions>
          <Button
            render={
              <Link
                params={{ channelId: request.conversationId }}
                to="/channel/$channelId"
              />
            }
            size="sm"
            variant="outline"
          >
            Open
          </Button>
        </ItemActions>
      ) : null}
    </Item>
  );
}
