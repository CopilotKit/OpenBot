import {
  IconSend,
  IconUserCheck,
  IconUserMinus,
  IconUserQuestion,
} from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  JOIN_REQUESTS_HASH,
  JOIN_REQUESTS_PATH,
  SENT_LINE,
} from "@/lib/organizations/join-requests";
import { relativeTime } from "@/lib/relative-time";
import { ListRows, NoteLine, NothingListed } from "./organization-card-parts";
import type { SettingsToolCardProps } from "./registry";
import {
  type SettingsChange,
  SettingsChangeCard,
  SettingsChangeRows,
  type SettingsChangeState,
} from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * The chat cards for requests to join an organization, drawn as Organization settings' Requests
 * section draws a request: the person's picture, name and address, what they wrote and when. Live, on
 * the approval card, and after a reload from what the tool answered.
 *
 * - `manage_people` `list_join_requests`: every request waiting for the organization's answer.
 * - `manage_people` `approve_join_request`: somebody let in as a member, their status before and
 *   after. Asks every time: it widens who's in.
 * - `manage_people` `decline_join_request`: a request turned down. Asks every time.
 * - `manage_my_membership` `request_to_join`: the person's own ask. It never names the organization:
 *   the server answers the same whatever it knows, and neither does the card.
 *
 * Every answer is read defensively: a field missing or unknown is left out, never guessed.
 */

/** Somebody who asked, as the tool names them. */
export type JoinPerson = {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
};

/** One request, as the tool answers it. */
export type ListedJoinRequest = {
  id: string;
  person: JoinPerson;
  message: string | null;
  requestedAt: string;
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A person as the tool names them, or null where there's no address to name them by. */
export function joinPersonOf(value: unknown): JoinPerson | null {
  if (!isObject(value)) return null;
  const email = text(value.email);
  const name = text(value.name);
  if (!email && !name) return null;
  return {
    id: text(value.id) ?? email ?? name ?? "",
    email: email ?? "",
    name,
    image: text(value.image),
  };
}

/** A request as the tool answers it, or null where it doesn't read as one. */
export function joinRequestOf(value: unknown): ListedJoinRequest | null {
  if (!isObject(value)) return null;
  const person = joinPersonOf(value.person);
  const id = text(value.id);
  if (!person || !id) return null;
  return {
    id,
    person,
    message: text(value.message)?.trim() ?? null,
    requestedAt: text(value.requestedAt) ?? "",
  };
}

/** The requests a list answers, or null when the answer holds no list. */
export function joinRequestsOf(
  output: Record<string, unknown> | null,
): ListedJoinRequest[] | null {
  if (!output || !Array.isArray(output.joinRequests)) return null;
  return output.joinRequests.flatMap((each) => {
    const request = joinRequestOf(each);
    return request ? [request] : [];
  });
}

const nameOf = (person: JoinPerson) => person.name ?? person.email;

/** Who asked, as the Requests section's row draws them: picture, name, then address and when. */
export function JoinRequestRow({
  person,
  message,
  requestedAt,
}: {
  person: JoinPerson;
  message?: string | null;
  requestedAt?: string | null;
}) {
  const second = [
    person.name && person.email ? person.email : null,
    requestedAt ? `Asked ${relativeTime(requestedAt)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Item data-join-person={person.email || person.id} size="sm">
      <ItemMedia>
        <PersonAvatar person={person} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto min-w-0">
          <span className="truncate">{nameOf(person)}</span>
        </ItemTitle>
        {second ? (
          <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
            {second}
          </ItemDescription>
        ) : null}
        {message ? (
          <ItemDescription
            className="line-clamp-none text-foreground [overflow-wrap:anywhere]"
            data-slot="join-request-message"
          >
            “{message}”
          </ItemDescription>
        ) : null}
      </ItemContent>
    </Item>
  );
}

/** The link to where an admin answers them, once the call is done. */
function requestsLink(state: SettingsChangeState) {
  return state === "done"
    ? {
        link: {
          to: `${JOIN_REQUESTS_PATH}#${JOIN_REQUESTS_HASH}`,
          label: "Open Organization settings",
        },
      }
    : {};
}

export function ListJoinRequestsCard({
  output,
  state,
  reason,
}: Pick<SettingsToolCardProps, "output" | "state" | "reason">) {
  const requests = joinRequestsOf(output);
  const waiting = requests?.length ?? 0;
  return (
    <SettingsReadCard
      caption={
        requests
          ? waiting === 0
            ? "No requests waiting."
            : `${waiting} ${waiting === 1 ? "request" : "requests"} waiting for an answer`
          : "Requests to join your organization"
      }
      icon={IconUserQuestion}
      state={state}
      title="Requests to join"
      {...requestsLink(state)}
      {...(reason ? { reason } : {})}
    >
      {requests && requests.length > 0 ? (
        <ListRows keyOf={(one) => one.id} label="Requests" rows={requests}>
          {(request) => (
            <JoinRequestRow
              message={request.message}
              person={request.person}
              requestedAt={request.requestedAt}
            />
          )}
        </ListRows>
      ) : (
        <NothingListed>Nobody is waiting to join.</NothingListed>
      )}
    </SettingsReadCard>
  );
}

/** The status rows a decision draws: waiting, then a member or turned down. */
function statusChange(
  value: unknown,
  answer: "approved" | "declined",
): SettingsChange | null {
  const change = isObject(value) ? value : null;
  const summary = text(change?.summary);
  if (!summary) return null;
  return {
    summary,
    changes: [
      {
        label: "Status",
        before: "Waiting for an answer",
        after: answer === "approved" ? "Member" : "Turned down",
      },
    ],
  };
}

/** Who a decision is about: the answer's person, or the one its change names before and after. */
function personAnswered(output: Record<string, unknown> | null) {
  const change = isObject(output?.change) ? output.change : null;
  const before = isObject(change?.before) ? change.before : null;
  const after = isObject(change?.after) ? change.after : null;
  const member = isObject(output?.member) ? output.member : null;
  return (
    joinPersonOf(output?.person) ??
    joinPersonOf(before?.person) ??
    joinPersonOf(after?.person) ??
    joinPersonOf(member)
  );
}

export function AnswerJoinRequestCard({
  answer,
  output,
  state,
  reason,
}: Pick<SettingsToolCardProps, "output" | "state" | "reason"> & {
  answer: "approved" | "declined";
}) {
  const person = personAnswered(output);
  const change = statusChange(output?.change, answer);
  const approved = answer === "approved";
  return (
    <SettingsChangeCard
      change={state === "done" ? change : null}
      icon={approved ? IconUserCheck : IconUserMinus}
      state={state}
      stateLabels={
        approved
          ? { running: "Approving", done: "Approved", refused: "Not approved" }
          : { running: "Declining", done: "Declined", refused: "Not declined" }
      }
      title={approved ? "Let someone in" : "Turn down a request to join"}
      {...(person ? { lead: <JoinRequestRow person={person} /> } : {})}
      {...(reason ? { reason } : {})}
      {...requestsLink(state)}
    >
      {state === "done" ? (
        <NoteLine>
          {approved
            ? "They're a member now, and OpenBot told them."
            : "OpenBot told them, without your organization's name."}
        </NoteLine>
      ) : null}
    </SettingsChangeCard>
  );
}

/** The approval body for letting somebody in or turning them down: who, and their status before and after. */
export function JoinRequestApproval({
  tool,
  change,
}: {
  tool: "approve_join_request" | "decline_join_request";
  change: SettingsChange;
}) {
  const before = isObject(change.before) ? change.before : null;
  const after = isObject(change.after) ? change.after : null;
  const person = joinPersonOf(before?.person) ?? joinPersonOf(after?.person);
  const rows = statusChange(
    change,
    tool === "approve_join_request" ? "approved" : "declined",
  );
  return (
    <div className="flex flex-col gap-3" data-slot="join-request-approval">
      <p className="text-sm">{change.summary}</p>
      {person ? <JoinRequestRow person={person} /> : null}
      {rows ? <SettingsChangeRows change={rows} state="waiting" /> : null}
    </div>
  );
}

/**
 * The person's own ask, from `manage_my_membership`. What they wrote, and once sent, the same words as
 * the page: never the organization, which the card doesn't know and the server never says.
 */
export function RequestToJoinCard({
  args,
  state,
  reason,
}: Pick<SettingsToolCardProps, "args" | "state" | "reason">) {
  const message = text(args.message)?.trim();
  return (
    <SettingsChangeCard
      change={null}
      icon={IconSend}
      state={state}
      stateLabels={{ running: "Sending", done: "Sent", refused: "Not sent" }}
      title="Ask to join an organization"
      {...(reason ? { reason } : {})}
    >
      {message ? (
        <p
          className="text-sm [overflow-wrap:anywhere]"
          data-slot="join-request-message"
        >
          “{message}”
        </p>
      ) : null}
      {state === "done" ? (
        <p className="text-muted-foreground text-sm" role="status">
          {SENT_LINE}
        </p>
      ) : null}
    </SettingsChangeCard>
  );
}

/** The approval body for the person's own ask: what they'll send, and nothing about where. */
export function RequestToJoinApproval({
  args,
}: {
  args: Record<string, unknown>;
}) {
  const message = text(args.message)?.trim();
  return (
    <div className="flex flex-col gap-3" data-slot="request-to-join-approval">
      <p className="text-sm">
        Ask the organization's admins to let you in. They see your name, your
        email address{message ? " and your message" : ""}.
      </p>
      {message ? (
        <p
          className="text-sm [overflow-wrap:anywhere]"
          data-slot="join-request-message"
        >
          “{message}”
        </p>
      ) : null}
    </div>
  );
}
