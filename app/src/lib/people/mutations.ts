import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  reactivatePerson,
  restorePersonAccess,
  revokePersonAccess,
  signOutPerson,
  suspendPerson,
  updatePerson,
} from "@/lib/api/generated/people/people";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  changedList,
  inEveryList,
  optimisticallyAcross,
} from "@/lib/optimistic-lists";
import { type Person, peopleKeys, personOf } from "./queries";

const FALLBACK = "Could not update that person";

/** Everybody read again behind the screen: a write here is done when the server answers. */
function refreshPeople(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: peopleKeys.all }));
}

/** A person as the server just answered them, on every search of the list they are in. */
function putPerson(queryClient: QueryClient, person: Person) {
  inEveryList<Person>(queryClient, peopleKeys.all, "people", (people) =>
    people.map((one) => (one.id === person.id ? person : one)),
  );
}

/** The writes to a person's role, so the refetch after them waits for the last. */
export const setPersonRoleMutationKey = [...peopleKeys.all, "role"] as const;

type RoleChange = { userId: string; role: "admin" | "member" };

/**
 * Make somebody an admin, or a member again: the Admin switch on People.
 *
 * The switch says the new role from the frame it is pressed in, and waits, disabled, while the server
 * decides; a refusal puts the old role back beside the server's sentence. The person as the server
 * answers them then goes in, and the list is read again behind the screen.
 */
export function setPersonRoleMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: RoleChange): Promise<Person> =>
      personOf(
        (
          await updatePerson(
            organizationId(),
            variables.userId,
            { role: variables.role },
            { "Idempotency-Key": idempotencyKey() },
            { fallback: FALLBACK },
          )
        ).person,
      ),
    ...optimisticallyAcross<RoleChange>(queryClient, {
      mutationKey: setPersonRoleMutationKey,
      queryKey: () => peopleKeys.all,
      apply: (data, { userId, role }) =>
        changedList<Person>(data, "people", (people) =>
          people.map((one) =>
            // An owner's role is not this switch's to change.
            one.id === userId && one.role !== "owner" ? { ...one, role } : one,
          ),
        ),
    }),
    onSuccess: (person) => putPerson(queryClient, person),
  });
}

/** The writes that remove or suspend somebody's access or give it back, so each row can wait on its own. */
export const setPersonAccessMutationKey = [
  ...peopleKeys.all,
  "access",
] as const;

/**
 * Remove somebody's access, or give it back.
 *
 * One mutation rather than two, because the row is a single decision with two directions and the
 * screen renders the same control either way. The API has an action for each direction.
 *
 * Never drawn before the server says so: until it has, they still have access (or still don't), and
 * the button says the write is out. The person as the server answers them goes in at once, so the
 * row says Removed (or Restore turns back into Remove) when the server has done it, and the list is
 * read again behind the screen.
 */
export function setPersonAccessMutationOptions(queryClient: QueryClient) {
  return personActionMutationOptions(
    queryClient,
    (variables: { revoked: boolean }) =>
      variables.revoked ? revokePersonAccess : restorePersonAccess,
  );
}

/** Suspend somebody, or give them their access back. Drawn when the server has done it, as removing is. */
export function setPersonSuspendedMutationOptions(queryClient: QueryClient) {
  return personActionMutationOptions(
    queryClient,
    (variables: { suspended: boolean }) =>
      variables.suspended ? suspendPerson : reactivatePerson,
  );
}

/** Sign somebody out of all their devices. Answers whether they stay signed in to another organization. */
export function signOutPersonMutationOptions() {
  return mutationOptions({
    mutationFn: async (userId: string) =>
      signOutPerson(
        organizationId(),
        userId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not sign that person out" },
      ),
  });
}

function personActionMutationOptions<Variables>(
  queryClient: QueryClient,
  actionFor: (variables: Variables) => typeof revokePersonAccess,
) {
  return mutationOptions({
    mutationKey: setPersonAccessMutationKey,
    mutationFn: async (
      variables: Variables & { userId: string },
    ): Promise<Person> =>
      personOf(
        (
          await actionFor(variables)(
            organizationId(),
            variables.userId,
            { "Idempotency-Key": idempotencyKey() },
            { fallback: FALLBACK },
          )
        ).person,
      ),
    onSuccess: (person) => {
      putPerson(queryClient, person);
      refreshPeople(queryClient);
    },
  });
}
