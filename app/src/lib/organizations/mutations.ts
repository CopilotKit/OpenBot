import {
  MutationObserver,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  AssignableRole,
  OrganizationInvitationResponse,
} from "@/lib/api/generated/model";
import {
  acceptInvitation,
  approveOrganizationJoinRequest,
  cancelOrganizationInvitation,
  createOrganization,
  createOrganizationInvitation,
  declineInvitation,
  declineOrganizationJoinRequest,
  deleteOrganization,
  removeOrganizationMember,
  requestToJoinOrganization,
  updateOrganization,
  updateOrganizationMember,
} from "@/lib/api/generated/organizations/organizations";
import { idempotencyKey } from "@/lib/api/request";
import { authKeys } from "@/lib/auth/queries";
import type { KnownRole } from "@/lib/auth/roles";
import { inBackground } from "@/lib/in-background";
import {
  changedList,
  inEveryList,
  optimisticallyAcross,
} from "@/lib/optimistic-lists";
import { planKeys } from "@/lib/plan/queries";
import { currentOrganizationId, setCurrentOrganization } from "./current";
import {
  type JoinRequest,
  type OrganizationMemberSummary,
  type OrganizationSummary,
  type OwnOrganizations,
  organizationKeys,
  type ReceivedInvitation,
  type SentInvitation,
  leaveForSwitch,
  workIn,
} from "./queries";

const CREATE_FALLBACK = "Couldn't create the organization. Try again.";
const RENAME_FALLBACK = "Couldn't rename the organization. Try again.";
const INVITE_FALLBACK = "Couldn't send the invitation. Try again.";
const CANCEL_FALLBACK = "Couldn't cancel the invitation. Try again.";
const REMOVE_FALLBACK = "Couldn't remove them. Try again.";
const CHANGE_ROLE_FALLBACK = "Couldn't change their role. Try again.";
const LEAVE_FALLBACK = "Couldn't leave the organization. Try again.";
const ACCEPT_FALLBACK = "Couldn't accept the invitation. Try again.";
const DECLINE_FALLBACK = "Couldn't decline the invitation. Try again.";
const DELETE_FALLBACK = "Couldn't delete the organization. Try again.";
const ASK_TO_JOIN_FALLBACK = "Couldn't send your request. Try again.";
const APPROVE_JOIN_FALLBACK = "Couldn't let them in. Try again.";
const DECLINE_JOIN_FALLBACK = "Couldn't turn down the request. Try again.";

/**
 * Everything read about organizations is read again: the list, members and invitations alike, and
 * what the seats cost, which follows how many people are in or invited.
 */
function invalidateOrganizations(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: organizationKeys.all }),
    queryClient.invalidateQueries({ queryKey: planKeys.price() }),
  ]);
}

/**
 * Everything about organizations read again behind the screen: a write here is done when the server
 * answers, and what the answer said is already in the cache (`lib/in-background.ts`).
 */
const refreshOrganizations = (queryClient: QueryClient) =>
  inBackground(invalidateOrganizations(queryClient));

/** The person's organizations as the server just answered one of them: replaced, or added last. */
function putOrganization(
  queryClient: QueryClient,
  organization: OrganizationSummary,
) {
  queryClient.setQueryData<OwnOrganizations | null>(
    organizationKeys.mine(),
    (mine) =>
      mine && {
        ...mine,
        organizations: mine.organizations.some(
          (one) => one.id === organization.id,
        )
          ? mine.organizations.map((one) =>
              one.id === organization.id ? organization : one,
            )
          : [...mine.organizations, organization],
      },
  );
}

/** A member as the server just answered them, on every list of the organization's members. */
function putMember(
  queryClient: QueryClient,
  organizationId: string,
  member: OrganizationMemberSummary,
) {
  inEveryList<OrganizationMemberSummary>(
    queryClient,
    organizationKeys.members(organizationId),
    "members",
    (members) => members.map((one) => (one.id === member.id ? member : one)),
  );
  // Their own role, where the member is the person asking: what the page offers them follows it.
  const me = queryClient.getQueryData<{ id?: string } | null>(
    authKeys.currentUser(),
  );
  if (me?.id !== member.id) return;
  queryClient.setQueryData<OwnOrganizations | null>(
    organizationKeys.mine(),
    (mine) =>
      mine && {
        ...mine,
        organizations: mine.organizations.map((one) =>
          one.id === organizationId ? { ...one, role: member.role } : one,
        ),
      },
  );
}

/** The writes that change a member's role, so the refetch after them waits for the last. */
export const changeMemberRoleMutationKey = [
  ...organizationKeys.all,
  "change-role",
] as const;

/**
 * Work in another of the person's organizations.
 *
 * The server moves the session first, and refuses an organization the person is not in. Then
 * `leave` runs (the caller takes the person home, so no screen of the organization being left is
 * drawn again for the new one), and only then does the app change over: everything it held for the
 * old organization is dropped (query-client.ts) and every screen is drawn again from the new one.
 */
export function switchOrganizationMutationOptions(
  queryClient: QueryClient,
  leave: () => Promise<void> = async () => {},
) {
  return mutationOptions({
    mutationFn: (organizationId: string) => workIn(organizationId),
    onSuccess: async (_done, organizationId) => {
      await leave();
      changeOver(queryClient, organizationId);
    },
  });
}

/**
 * The app works in `organizationId` from now on, once the server does (`workIn`): everything held
 * for the old one is dropped (query-client.ts), and the list says so at once and is read again
 * behind the screen. A switch, and a link that names another of the person's organizations
 * (link-organization.ts), both change over here.
 */
export function changeOver(queryClient: QueryClient, organizationId: string) {
  setCurrentOrganization(organizationId);
  queryClient.setQueryData<OwnOrganizations | null>(
    organizationKeys.mine(),
    (mine) =>
      mine && {
        ...mine,
        currentId: organizationId,
        organizations: mine.organizations.map((one) => ({
          ...one,
          active: one.id === organizationId,
        })),
      },
  );
  refreshOrganizations(queryClient);
}

/**
 * Work in an organization the person has just made, by the switcher's own path
 * ({@link switchOrganizationMutationOptions}: the server first, then home, then the app changes over),
 * for a create that finished where no screen is waiting on it: the write a hosted sign-in renewal
 * interrupted and sent again on the way back (lib/auth/replay-follow-ups.ts). The New organization
 * dialog switches itself, through the same path (`useSwitchOrganization`). Nothing when the app
 * already works there. A switch the server refuses throws its sentence.
 */
export async function workInMade(
  queryClient: QueryClient,
  organizationId: string,
): Promise<void> {
  if (currentOrganizationId() === organizationId) return;
  await new MutationObserver(
    queryClient,
    switchOrganizationMutationOptions(queryClient, leaveForSwitch),
  ).mutate(organizationId);
}

/**
 * Create an organization, owned by the person who asked. A refusal is the server's own sentence.
 * The server keeps the person's session where it was (the API's `createOrganization`), so switching
 * to the new one, as the New organization dialog promises, is the caller's next step: the dialog's
 * own, or {@link workInMade} for a create a sign-in renewal sent again.
 */
export function createOrganizationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (name: string): Promise<OrganizationSummary> =>
      (
        await createOrganization(
          { name },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: CREATE_FALLBACK },
        )
      ).organization,
    onSuccess: (organization) => {
      putOrganization(queryClient, organization);
      refreshOrganizations(queryClient);
    },
  });
}

/** Give an organization a new name. Only its owner and admins can; anybody else is refused in words. */
export function renameOrganizationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      organizationId: string;
      name: string;
    }): Promise<OrganizationSummary> =>
      (
        await updateOrganization(
          variables.organizationId,
          { name: variables.name },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: RENAME_FALLBACK },
        )
      ).organization,
    onSuccess: (organization) => {
      putOrganization(queryClient, organization);
      refreshOrganizations(queryClient);
    },
  });
}

/**
 * Invite the person with an address to an organization, with a role. The answer says how they hear
 * of it: `emailed`, or `link` when the inviter passes the invitation's link on themselves.
 */
export function inviteToOrganizationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      organizationId: string;
      email: string;
      role: AssignableRole;
    }): Promise<OrganizationInvitationResponse> =>
      createOrganizationInvitation(
        variables.organizationId,
        { email: variables.email, role: variables.role },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: INVITE_FALLBACK },
      ),
    onSuccess: ({ invitation }, { organizationId }) => {
      putSentInvitation(queryClient, organizationId, invitation);
      refreshOrganizations(queryClient);
    },
  });
}

/**
 * An invitation the server just sent, on the organization's lists of them, newest first: in place of
 * the one it replaces, or at the top of every list no search narrows. A searched list waits for its
 * read, which knows whether the address matches.
 */
function putSentInvitation(
  queryClient: QueryClient,
  organizationId: string,
  invitation: SentInvitation,
) {
  for (const [key, data] of queryClient.getQueriesData({
    queryKey: organizationKeys.sentInvitations(organizationId),
  })) {
    const search = (key[3] as { search?: string } | undefined)?.search ?? "";
    const held = changedList<SentInvitation>(data, "invitations", (list) =>
      list.some((one) => one.id === invitation.id)
        ? list.map((one) => (one.id === invitation.id ? invitation : one))
        : list,
    );
    if (held === undefined) continue;
    const listed = (
      Array.isArray(held)
        ? held
        : (
            held as { pages: { invitations: SentInvitation[] }[] }
          ).pages.flatMap((page) => page.invitations)
    ).some((one: SentInvitation) => one.id === invitation.id);
    if (listed || search !== "") {
      queryClient.setQueryData(key, held);
      continue;
    }
    if (Array.isArray(held)) {
      queryClient.setQueryData(key, [invitation, ...held]);
      continue;
    }
    const paged = held as { pages: { invitations: SentInvitation[] }[] };
    queryClient.setQueryData(key, {
      ...paged,
      pages: paged.pages.map((page, index) =>
        index === 0
          ? { ...page, invitations: [invitation, ...page.invitations] }
          : page,
      ),
    });
  }
}

/** Take back an invitation an organization sent, whatever state it is in. */
export function cancelSentInvitationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      organizationId: string;
      invitationId: string;
    }): Promise<void> =>
      cancelOrganizationInvitation(
        variables.organizationId,
        variables.invitationId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: CANCEL_FALLBACK },
      ),
    // Off its lists once the server has taken it back: until then it can still be accepted.
    onSuccess: (_done, { organizationId, invitationId }) => {
      inEveryList<SentInvitation>(
        queryClient,
        organizationKeys.sentInvitations(organizationId),
        "invitations",
        (list) => list.filter((one) => one.id !== invitationId),
      );
      refreshOrganizations(queryClient);
    },
  });
}

/** The writes that end somebody's membership, so each member's row can wait on its own. */
export const removeOrganizationMemberMutationKey = [
  ...organizationKeys.all,
  "remove-member",
] as const;

/** End somebody's membership of an organization. The server refuses removing its owner, in words. */
export function removeOrganizationMemberMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationKey: removeOrganizationMemberMutationKey,
    mutationFn: (variables: {
      organizationId: string;
      personId: string;
    }): Promise<void> =>
      removeOrganizationMember(
        variables.organizationId,
        variables.personId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: REMOVE_FALLBACK },
      ),
    // Off the members' lists once the server has ended the membership, never before.
    onSuccess: (_done, { organizationId, personId }) => {
      inEveryList<OrganizationMemberSummary>(
        queryClient,
        organizationKeys.members(organizationId),
        "members",
        (members) => members.filter((one) => one.id !== personId),
      );
      refreshOrganizations(queryClient);
    },
  });
}

type RoleChange = {
  organizationId: string;
  personId: string;
  /** Only a role this app knows: one from `givableRoles`. */
  role: KnownRole;
};

/**
 * Give a member of an organization another role. Which roles the person asking may give is the
 * server's verdict on each member (`assignableRoles`), and a change it refuses is refused in words.
 *
 * DRAWN AT ONCE BETWEEN ADMIN AND MEMBER: the member's row says the new role from the frame it is
 * chosen in, the Role menu waits while the server decides, and a refusal puts the old role back
 * beside the server's sentence. Ownership is not drawn before the server says so: making somebody
 * an owner, or an owner anything else, is asked about first and shown once it is done. The member as
 * the server answers them (their new role, and the roles the person asking may now give them) then
 * goes in, and everything about organizations is read again behind the screen, the person's own
 * list included: the role that changed can be theirs.
 */
export function changeMemberRoleMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      variables: RoleChange,
    ): Promise<OrganizationMemberSummary> =>
      (
        await updateOrganizationMember(
          variables.organizationId,
          variables.personId,
          { role: variables.role },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: CHANGE_ROLE_FALLBACK },
        )
      ).member,
    ...optimisticallyAcross<RoleChange>(queryClient, {
      mutationKey: changeMemberRoleMutationKey,
      queryKey: ({ organizationId }) =>
        organizationKeys.members(organizationId),
      apply: (data, { personId, role }) =>
        role === "owner"
          ? undefined
          : changedList<OrganizationMemberSummary>(
              data,
              "members",
              (members) =>
                members.some(
                  (one) => one.id === personId && one.role === "owner",
                )
                  ? members
                  : members.map((one) =>
                      one.id === personId ? { ...one, role } : one,
                    ),
            ),
      refresh: () => [organizationKeys.all],
    }),
    onSuccess: (member, { organizationId }) =>
      putMember(queryClient, organizationId, member),
  });
}

/**
 * Leave an organization, as the person signed in. Somebody who leaves the one they are working in
 * is moved to another of theirs (`moveOffGone`).
 */
export function leaveOrganizationMutationOptions(
  queryClient: QueryClient,
  leave: () => Promise<void> = async () => {},
) {
  return mutationOptions({
    mutationFn: (organizationId: string): Promise<void> =>
      removeOrganizationMember(
        organizationId,
        "me",
        { "Idempotency-Key": idempotencyKey() },
        { fallback: LEAVE_FALLBACK },
      ),
    onSuccess: (_done, organizationId) =>
      moveOffGone(queryClient, organizationId, leave),
  });
}

/**
 * After the person is no longer in `organizationId` (they left it, or deleted it): somebody working in it is moved to
 * another of theirs the way a switch moves them, the session first, then `leave` (the caller takes them home), then the
 * app changes over. Nothing is read again before that, so no screen asks the organization that is gone for anything.
 * Should the session not move, the list of their organizations moves it when it is read (./queries.ts).
 */
async function moveOffGone(
  queryClient: QueryClient,
  organizationId: string,
  leave: () => Promise<void>,
): Promise<void> {
  const next = queryClient
    .getQueryData<OwnOrganizations | null>(organizationKeys.mine())
    ?.organizations.find((one) => one.id !== organizationId);
  if (next && currentOrganizationId() === organizationId) {
    const moved = await workIn(next.id).then(
      () => true,
      () => false,
    );
    if (moved) {
      await leave();
      setCurrentOrganization(next.id);
    }
  }
  /*
   * Gone from their list once the server says so, and the list read again behind the screen. Still
   * working in it (the session did not move), the list is left for that read, which moves it.
   */
  const now = currentOrganizationId();
  if (now !== organizationId)
    queryClient.setQueryData<OwnOrganizations | null>(
      organizationKeys.mine(),
      (mine) =>
        mine && {
          ...mine,
          currentId: now ?? mine.currentId,
          organizations: mine.organizations
            .filter((one) => one.id !== organizationId)
            .map((one) => ({
              ...one,
              active: one.id === (now ?? mine.currentId),
            })),
        },
    );
  refreshOrganizations(queryClient);
}

/**
 * Delete an organization and what is in it. Only an owner can, and a person's own organization and `default` stay:
 * the server refuses those in its own words, which the caller shows. Somebody working in it is moved to another of
 * their organizations, as after leaving one.
 */
export function deleteOrganizationMutationOptions(
  queryClient: QueryClient,
  leave: () => Promise<void> = async () => {},
) {
  return mutationOptions({
    mutationFn: (organizationId: string): Promise<void> =>
      deleteOrganization(
        organizationId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: DELETE_FALLBACK },
      ),
    onSuccess: (_done, organizationId) =>
      moveOffGone(queryClient, organizationId, leave),
  });
}

/**
 * Join the organization an invitation is for. The person keeps working where they were: switching
 * to it is the caller's next step. One that expired, was canceled or was already answered is
 * refused in the server's sentence.
 */
export function acceptInvitationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (invitationId: string): Promise<OrganizationSummary> =>
      (
        await acceptInvitation(
          invitationId,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: ACCEPT_FALLBACK },
        )
      ).organization,
    // Joined: the organization is theirs to switch to, and the invitation is answered.
    onSuccess: (organization, invitationId) => {
      putOrganization(queryClient, organization);
      answered(queryClient, invitationId, "accepted");
      refreshOrganizations(queryClient);
    },
    // A refusal means the invitation changed under the page (it expired, or was canceled or
    // answered elsewhere), so it is read again: the row then says what it is now and offers
    // nothing to press. The server's sentence is shown at once, not after that read.
    onError: () => refreshOrganizations(queryClient),
  });
}

/** Turn an invitation down. It leaves the person's list. */
export function declineInvitationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (invitationId: string): Promise<void> =>
      declineInvitation(
        invitationId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: DECLINE_FALLBACK },
      ),
    onSuccess: (_done, invitationId) => {
      answered(queryClient, invitationId, "declined");
      refreshOrganizations(queryClient);
    },
    // As for accepting: a refusal means the invitation is no longer what the row shows.
    onError: () => refreshOrganizations(queryClient),
  });
}

/**
 * An invitation the server says the person has answered: off the list of those waiting for them,
 * and its own page saying how it was answered.
 */
function answered(
  queryClient: QueryClient,
  invitationId: string,
  status: "accepted" | "declined",
) {
  queryClient.setQueryData<ReceivedInvitation[]>(
    organizationKeys.invitations(),
    (list) => list?.filter((one) => one.id !== invitationId),
  );
  queryClient.setQueryData<ReceivedInvitation | null>(
    organizationKeys.invitation(invitationId),
    (invitation) => invitation && { ...invitation, status },
  );
}

/**
 * Ask the admins of the organization a link names to let the person in, with what they wrote. The
 * server answers the same whether the organization exists, whether they're in it or already asked,
 * so nothing here learns anything about it and nothing is cached: there's nothing the person can
 * read about an organization they're not in. Asking again while a request waits keeps that one.
 * Past 10 asks an hour the server refuses in its own sentence (429), which the page says.
 */
export function requestToJoinOrganizationMutationOptions() {
  return mutationOptions({
    mutationFn: (variables: {
      /** The organization the link names, by its id or its slug, as the link has it. */
      organizationId: string;
      message: string;
    }): Promise<void> => {
      const message = variables.message.trim();
      return requestToJoinOrganization(
        {
          organizationId: variables.organizationId,
          ...(message ? { message } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: ASK_TO_JOIN_FALLBACK },
      );
    },
  });
}

/** A request to join the server has answered or no longer has: off the organization's list. */
function offJoinRequests(
  queryClient: QueryClient,
  organizationId: string,
  joinRequestId: string,
) {
  queryClient.setQueryData<JoinRequest[]>(
    organizationKeys.joinRequests(organizationId),
    (list) => list?.filter((one) => one.id !== joinRequestId),
  );
}

type JoinRequestAnswer = { organizationId: string; joinRequestId: string };

/**
 * Let in somebody who asked to join, as a member. An organization that pays for each member needs a
 * seat for them as an invitation does (SEAT_REQUIRED, `seat.ts`). A request somebody else already
 * answered is refused (409): the list is read again, so its row goes.
 */
export function approveJoinRequestMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (
      variables: JoinRequestAnswer,
    ): Promise<OrganizationMemberSummary> =>
      approveOrganizationJoinRequest(
        variables.organizationId,
        variables.joinRequestId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: APPROVE_JOIN_FALLBACK },
      ).then((answer) => answer.member),
    onSuccess: (_member, { organizationId, joinRequestId }) => {
      offJoinRequests(queryClient, organizationId, joinRequestId);
      // A new member: the members, the seats and the plan are read again behind the screen.
      refreshOrganizations(queryClient);
    },
    onError: () => refreshOrganizations(queryClient),
  });
}

/** Turn down a request to join. The person is told, without the organization's name. */
export function declineJoinRequestMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: JoinRequestAnswer): Promise<void> =>
      declineOrganizationJoinRequest(
        variables.organizationId,
        variables.joinRequestId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: DECLINE_JOIN_FALLBACK },
      ),
    onSuccess: (_done, { organizationId, joinRequestId }) => {
      offJoinRequests(queryClient, organizationId, joinRequestId);
      refreshOrganizations(queryClient);
    },
    onError: () => refreshOrganizations(queryClient),
  });
}
