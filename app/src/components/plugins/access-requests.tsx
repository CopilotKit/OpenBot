import { IconInbox } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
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
import {
  approveAppAccessRequestMutationOptions,
  dismissAppAccessRequestMutationOptions,
} from "@/lib/app-access/mutations";
import {
  type AppAccessRequest,
  appAccessInboxQueryOptions,
} from "@/lib/app-access/queries";
import { useAppsOpen } from "@/lib/enterprise/apps-open";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import {
  DELETED_USER,
  isDeletedUser,
  personLabel,
} from "@/lib/people/deleted-user";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

/**
 * The requests people have filed for an administrator to answer: switch an app on, give it to a
 * Bot, or connect its shared account.
 *
 * ONE SECTION, ON TWO SCREENS. An app's own admin page lists the requests about that app, because
 * that is where an administrator is already deciding about it. The Plugins list carries all of them,
 * because an app nobody has switched on has no page of its own to list them on — a Composio app
 * enabled by approving the request is exactly that case — and because a request nobody sees is a
 * person waiting for nothing.
 *
 * APPROVE DOES THE THING. The server switches the app on and grants it to the Bot in the same press,
 * or refuses with the step only an administrator can take first — a token to paste, a team account
 * to connect — and the request stays pending. That sentence is drawn on the row it is about, because
 * the screen's own banner is a long way from the button that was pressed.
 *
 * WHAT A GRANT GIVES FOLLOWS THE ORGANIZATION'S APPS SETTING (`useAppsOpen`), as the server's one
 * press does (`ownersOnePress` in openbot-backend). Open, the default: every action the app offers,
 * each write still behind its approvals. Locked down: the app's read-only actions and nothing else,
 * and an app with none is refused with a sentence pointing at the Bot's page. The row says which
 * before the press, and links to that page where it can. A request a Bot's card filed for actions it
 * needs names them, and approving gives those and nothing else, in either mode.
 *
 * REQUESTS, NOT CONNECTIONS. Each row names who asked, because they asked; nothing here says who has
 * connected what, which stays private to each person (see the note on `admin/plugins/$key.tsx`).
 *
 * Nothing at all while the read is open or when nothing is waiting: an empty section on every app's
 * page would teach an administrator to scroll past the heading.
 */
export function AccessRequestsSection({ app }: { app?: string }) {
  const inbox = useQuery(appAccessInboxQueryOptions(true, app));
  // Read before a row draws, so a grant's row says what approving gives here and never changes it.
  const open = useAppsOpen();
  if (inbox.isPending || open === undefined) return null;
  if (inbox.error)
    return (
      <PageSection title="Requests">
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            inbox.error,
            "Couldn't load access requests. Try again in a moment.",
          )}
        </p>
      </PageSection>
    );
  const requests = inbox.data?.requests ?? [];
  if (requests.length === 0) return null;
  return (
    <PageSection
      description={
        app
          ? "People asking for this app. Approve does what they asked, right away."
          : "People asking for an app to be turned on, given to a Bot, or connected. Approve does what they asked, right away."
      }
      title="Requests"
    >
      <PageRows>
        {requests.map((request, index) => (
          <Fragment key={request.id}>
            {index > 0 ? <Separator /> : null}
            <AccessRequestRow open={open} request={request} />
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}

/** What the request asks for, as the thing an administrator would do. */
export function askedFor(request: AppAccessRequest): string {
  const bot = request.botName ?? "a Bot";
  switch (request.kind) {
    case "enable":
      // Asked from Connections, with no Bot named: the app, added for everyone.
      return request.agentId === null
        ? `Add ${request.appTitle} for everyone`
        : `Turn on ${request.appTitle} for ${bot}`;
    case "grant": {
      // Asked from a card a Bot that holds the app put up for actions it wasn't given.
      const count = request.actions.length;
      if (count > 0)
        return `Give ${bot} ${count} more ${request.appTitle} ${count === 1 ? "action" : "actions"}`;
      return `Give ${request.appTitle} to ${bot}`;
    }
    case "connect_shared":
      return `Connect the shared ${request.appTitle} account`;
  }
}

function AccessRequestRow({
  request,
  open,
}: {
  request: AppAccessRequest;
  open: boolean;
}) {
  // One pair per row, so a refusal is drawn under the request it is about and nowhere else.
  const approve = useMutation(
    approveAppAccessRequestMutationOptions(queryClient),
  );
  const dismiss = useMutation(
    dismissAppAccessRequestMutationOptions(queryClient),
  );
  const busy = approve.isPending || dismiss.isPending;
  const error = approve.error ?? dismiss.error;
  // Named by a pseudonym, or with neither a name nor an address: they deleted their account.
  const who = isDeletedUser(request.requestedBy)
    ? DELETED_USER
    : personLabel({
        name: request.requesterName,
        email: request.requesterEmail,
      });
  return (
    <Item data-request={request.id} size="sm">
      <ItemMedia variant="icon">
        <IconInbox />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{askedFor(request)}</ItemTitle>
        {/*
         * Urgent first where they said so, and what they need it for in their own words, so an admin
         * reading down the list knows which to answer first and why.
         */}
        <ItemDescription className="line-clamp-none break-words">
          {request.urgent ? "Urgent. " : null}
          {who} asked {relativeTime(request.createdAt)}
          {request.kind === "connect_shared" && request.botName
            ? `, for ${request.botName}`
            : ""}
          {request.note ? <>: “{request.note.trim()}” </> : ". "}
          <GrantNote open={open} request={request} />
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          disabled={busy}
          onClick={() => {
            approve.reset();
            dismiss.mutate(request.id);
          }}
          size="sm"
          variant="ghost"
        >
          {dismiss.isPending ? "Dismissing…" : "Dismiss"}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            dismiss.reset();
            approve.mutate({ id: request.id });
          }}
          size="sm"
        >
          {approve.isPending ? "Approving…" : "Approve"}
        </Button>
      </ItemActions>
      {error ? (
        <ItemFooter>
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(error)}
          </p>
        </ItemFooter>
      ) : null}
    </Item>
  );
}

/**
 * What approving gives a Bot, for a request that grants one. While the organization's apps are open:
 * every action of the app, fewer chosen on the Bot's page under the app. Locked
 * down: the app's read-only actions, with the rest chosen on that page. Linked there for a grant,
 * whose app is already on and so has that page; an app still to be switched on has none until the
 * press that switches it on.
 *
 * A request that names actions gives exactly those, listed by their own names: this is an admin's
 * page, and the admin is deciding about those actions, not about the app.
 */
function GrantNote({
  request,
  open,
}: {
  request: AppAccessRequest;
  open: boolean;
}) {
  const paths = useManagePaths();
  if (request.kind === "connect_shared" || !request.agentId) return null;
  const bot = request.botName ?? "the Bot";
  const where = `the Bot's page under ${request.appTitle}`;
  const page =
    request.kind === "grant" ? (
      <Link {...paths.pluginBot(request.appKey, request.agentId)}>{where}</Link>
    ) : (
      where
    );
  if (request.actions.length > 0)
    return (
      <>
        Approving gives {bot} only {actionNames(request.actions)}. Choose any
        others on {page}.
      </>
    );
  if (open)
    return (
      <>
        Approving gives {bot} every {request.appTitle} action. Choose fewer on{" "}
        {page}.
      </>
    );
  return (
    <>
      Approving gives {bot} only {request.appTitle}'s read-only actions. Choose
      any others on {page}.
    </>
  );
}

/** The actions' own names, without the app id each is written under: "A, B and C". */
function actionNames(actions: readonly string[]): string {
  const names = actions.map((action) => {
    const slash = action.indexOf("/");
    return slash < 0 ? action : action.slice(slash + 1);
  });
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : (names[0] ?? "");
}

/**
 * How many requests are waiting, for a list row that wants to say so: one app's, or all of them.
 * Null while nothing is waiting or nothing has been read, so a row draws nothing rather than "0".
 */
export function usePendingRequestCounts() {
  const inbox = useQuery(appAccessInboxQueryOptions(true));
  return inbox.data?.counts ?? null;
}
