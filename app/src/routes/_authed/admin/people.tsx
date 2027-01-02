import { formatDate } from "@openbot/shared/time-text";
import {
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { SharedConversationsSection } from "@/components/admin/controls/shared-conversations-section";
import { TeamPage } from "@/components/edition/for-a-team";
import { IconSearch, IconUsers } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useManagesWindowsComputers } from "@/lib/deployment/queries";
import { terminateMemberComputersMutationOptions } from "@/lib/enterprise/mutations";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import {
  setPersonAccessMutationKey,
  setPersonAccessMutationOptions,
  setPersonRoleMutationKey,
  setPersonRoleMutationOptions,
  setPersonSuspendedMutationOptions,
  signOutPersonMutationOptions,
} from "@/lib/people/mutations";
import { type Person, peopleListQueryOptions } from "@/lib/people/queries";
import { NotReadYet } from "@/lib/value-unknown";
import {
  createWindowsMachineMutationOptions,
  windowsMachinesQueryOptions,
} from "@/lib/windows-computer/machines";
import { windowsMachineSaid } from "@/lib/windows-computer/words";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/people")({
  component: PeoplePageInEveryEdition,
});

/** What each provider is called, since the id it registers under is not a name. */
const PROVIDER_NAMES: Record<string, string> = {
  google: "Google",
  apple: "Apple",
  microsoft: "Microsoft",
  okta: "Okta",
};

/**
 * The second line of a person's row: how they got here, and when they were last here.
 *
 * The address is the title, so this is everything else worth knowing at a glance while deciding
 * whether somebody should still have access.
 */
function describe(person: Person, organization: string | undefined): string {
  const providers = person.providers
    .map((provider) => PROVIDER_NAMES[provider] ?? provider)
    .join(", ");
  const when = person.lastSignedInAt
    ? `last signed in ${formatDate(person.lastSignedInAt)}`
    : "never signed in";

  if (person.revoked)
    return `${organization ? `Removed from ${organization}` : "Access removed"} · ${providers || "no provider"} · ${when}`;
  if (person.suspended)
    return `Suspended · ${providers || "no provider"} · ${when}`;
  if (person.configuredAdmin) {
    return `Admin by configuration · ${when}`;
  }
  if (person.role === "owner")
    return `Owner · ${providers || "no provider"} · ${when}`;
  return `${providers || "no provider"} · ${when}`;
}

/**
 * Under an owner's row, where neither their Admin switch nor Remove can be used: why, and where
 * ownership changes when it can. A person's own organization keeps them as its one owner. In a
 * shared one an owner gives somebody the Owner role from the Members list on Organization settings
 * (organization-settings-page.tsx). Where OpenBot offers no organizations, there is no such page.
 */
function ownerHint(
  person: Person,
  isSelf: boolean,
  organization: { personal: boolean } | undefined,
): string {
  if (organization?.personal)
    return isSelf
      ? "This is your own organization, so you're always its owner."
      : `This is ${nameOf(person)}'s own organization, so they're always its owner.`;
  if (organization)
    return "Owners are always admins. An owner can change a member's role to Owner in Organization settings.";
  return "Owners are always admins.";
}

/** The organization the person is working in, where OpenBot offers organizations. */
function useCurrentOrganization() {
  const choices = useOrganizationChoices();
  return choices?.organizations.find((one) => one.id === choices.currentId);
}

/** What a person is called: their name, or their address when they have not given one. */
function nameOf(person: Person): string {
  return person.name?.trim() || person.email;
}

/**
 * The organization a removal takes somebody out of, where that is all it does: an OpenBot where
 * people may create organizations (`canCreate`, the server's verdict). There, Remove ends the person's membership of this organization alone, and their
 * account, sessions, API keys and other organizations stay theirs. Undefined where OpenBot keeps one
 * organization, where removing somebody still takes them out of OpenBot.
 */
function useRemovalOrganization(): string | undefined {
  const choices = useOrganizationChoices();
  if (!choices?.canCreate) return undefined;
  return choices.organizations.find((one) => one.id === choices.currentId)
    ?.name;
}

/**
 * Who has a write out on their row, by id: their role being changed, or their access removed or
 * given back (from the row or from Remove's dialog). Each row waits on its own write alone, so
 * changing one person leaves every other row as it was.
 */
function usePersonWrites() {
  const select = (write: { state: { variables: unknown } }) =>
    (write.state.variables as { userId: string } | undefined)?.userId;
  const role = useMutationState({
    filters: { mutationKey: setPersonRoleMutationKey, status: "pending" },
    select,
  });
  const access = useMutationState({
    filters: { mutationKey: setPersonAccessMutationKey, status: "pending" },
    select,
  });
  return (id: string) => role.includes(id) || access.includes(id);
}

function PeoplePage() {
  const [search, setSearch] = useState("");
  /*
   * Debounced, so typing a name is one request rather than one per keystroke against an aggregate
   * over every user in the deployment.
   */
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const people = useInfiniteQuery(peopleListQueryOptions(query));
  const rows = people.data?.pages.flatMap((page) => page.people) ?? [];
  const currentUser = useQuery(currentUserQueryOptions());
  const setRole = useMutation(setPersonRoleMutationOptions(queryClient));
  const setAccess = useMutation(setPersonAccessMutationOptions(queryClient));
  const setSuspended = useMutation(
    setPersonSuspendedMutationOptions(queryClient),
  );
  const writing = usePersonWrites();
  // Offboarding: stops this person's Bots' computers, keeping their disks. Access is unchanged.
  const terminate = useMutation(terminateMemberComputersMutationOptions());
  /*
   * Windows computers OpenBot makes for people, asked for only where the server says it keeps them
   * (the deployment's `managedWindowsComputers`). Nothing is added where the list can't be read.
   * Where OpenBot can't make them here (the server's `creation`), the ones it made still show, and
   * none is offered to be created.
   */
  const managesWindows = useManagesWindowsComputers();
  const windows = useQuery({
    ...windowsMachinesQueryOptions(),
    enabled: managesWindows,
  });
  const windowsCreation = windows.data?.creation === "available";
  const createWindows = useMutation(
    createWindowsMachineMutationOptions(queryClient),
  );
  // Kept while its dialog closes, so the question does not lose its name on the way out.
  const [removing, setRemoving] = useState<Person | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  // Likewise for Suspend and for Sign out, and whom the last sign-out was for.
  const [suspending, setSuspending] = useState<Person | null>(null);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [signingOut, setSigningOut] = useState<Person | null>(null);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [signedOut, setSignedOut] = useState<string | null>(null);
  // Likewise for a Windows computer's Create.
  const [creatingFor, setCreatingFor] = useState<Person | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const organization = useRemovalOrganization();
  const current = useCurrentOrganization();
  /*
   * INITIAL_ADMIN_EMAILS names the admins of the deployment's first organization (`default`, as the
   * API addresses it) and of no other, so only its People page says so.
   */
  const inFirstOrganization = useCurrentOrganizationId() === "default";

  // The server refuses these too. Disabling them here is so the screen does not offer something it
  // knows will be refused, not so the rule is enforced in the browser.
  const failure =
    setRole.error ?? setAccess.error ?? setSuspended.error ?? terminate.error;

  return (
    <PageShell
      description="Manage access for people who have signed in. Only admins can access the Admin pages."
      title="People"
    >
      <PageSection
        description={
          inFirstOrganization
            ? "Addresses in INITIAL_ADMIN_EMAILS are always admins. You can't change them here."
            : undefined
        }
        title="Who is here"
      >
        {failure ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(failure)}
          </p>
        ) : null}
        {terminate.data ? (
          <p className="mt-4 text-muted-foreground text-sm" role="status">
            Stopped {terminate.data.stopped.length}{" "}
            {terminate.data.stopped.length === 1 ? "computer" : "computers"}
            {terminate.data.failed.length > 0
              ? `. ${terminate.data.failed.length} couldn't be stopped`
              : ""}
            . Their disks are kept.
          </p>
        ) : null}
        {signedOut ? (
          <p className="mt-4 text-muted-foreground text-sm" role="status">
            {signedOut}
          </p>
        ) : null}
        {/*
          Server-side search. Filtering what already arrived would only search the first page, which
          is the opposite of what somebody looking for a colleague needs.
        */}
        <SearchInput
          aria-label="Search people"
          className="mt-4"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search by name or address"
          value={search}
        />

        {people.isPending ? (
          <NotReadYet
            className="mt-4"
            loading="Loading people"
            read={people}
            said="Couldn't load people. Try again in a moment."
          />
        ) : people.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              people.error,
              "Couldn't load people. Try again in a moment.",
            )}
          </p>
        ) : rows.length === 0 ? (
          <PageEmpty
            icon={query ? IconSearch : IconUsers}
            title={query ? "No matches" : "Nobody has signed in yet"}
          >
            {query
              ? `Nobody matches "${query}". Clear the search to see them all.`
              : "People show here once they do."}
          </PageEmpty>
        ) : (
          <PageRows>
            {rows.map((person, index) => {
              const isSelf = person.id === currentUser.data?.id;
              // Only this person's own write holds their row; everybody else's stays free.
              const busy = writing(person.id);
              /*
               * An owner governs the organization as an admin does, so their Admin switch reads on.
               * Their role is not this switch's to change (only an owner gives ownership away, in
               * Organization settings), and the server keeps the owner, so neither switch nor
               * Remove is offered for them.
               */
              const owner = person.role === "owner";
              // A server that can suspend says whether each person is, and can sign them out too.
              const suspends =
                person.suspended !== undefined && !person.revoked;
              const machine = windows.data?.machines.find(
                (one) => one.personId === person.id,
              );
              const refused =
                createWindows.error && createWindows.variables === person.id
                  ? createWindows.error
                  : undefined;

              return (
                <StaggerItem index={index} key={person.id}>
                  <Item size="sm">
                    <ItemContent>
                      <ItemTitle>{nameOf(person)}</ItemTitle>
                      <ItemDescription className="[overflow-wrap:anywhere]">
                        {person.name ? `${person.email} · ` : ""}
                        {describe(person, organization)}
                      </ItemDescription>
                      {/* A reason can be long, and an Azure id has no space to break at. */}
                      {machine ? (
                        <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
                          Windows computer: {windowsMachineSaid(machine)}
                        </ItemDescription>
                      ) : null}
                      {/* Why the owner's switch and Remove can't be used here. */}
                      {owner && !person.configuredAdmin ? (
                        <ItemDescription>
                          {ownerHint(person, isSelf, current)}
                        </ItemDescription>
                      ) : null}
                    </ItemContent>
                    {/* Up to four actions, with Create Windows computer: they wrap on a phone instead of running off it. */}
                    <ItemActions className="flex-wrap">
                      {/*
                       * Removing access is the louder decision, so it is a button rather than a
                       * second switch: two switches on one row invites somebody to flip the wrong
                       * one, and these two do very different things.
                       */}
                      {windowsCreation && !machine ? (
                        <Button
                          disabled={createWindows.isPending}
                          // It makes a VM that is billed, so it is asked about first, as Remove is.
                          onClick={() => {
                            setCreatingFor(person);
                            setCreateOpen(true);
                          }}
                          size="sm"
                          variant="outline"
                        >
                          Create Windows computer
                        </Button>
                      ) : null}
                      <Button
                        disabled={terminate.isPending}
                        onClick={() => terminate.mutate(person.id)}
                        size="sm"
                        variant="outline"
                      >
                        Stop computers
                      </Button>
                      {suspends && !isSelf ? (
                        <Button
                          aria-label={`Sign ${nameOf(person)} out of their devices`}
                          onClick={() => {
                            setSignedOut(null);
                            setSigningOut(person);
                            setSignOutOpen(true);
                          }}
                          size="sm"
                          variant="outline"
                        >
                          Sign out
                        </Button>
                      ) : null}
                      {suspends && !isSelf ? (
                        <Button
                          aria-label={`${person.suspended ? "Reactivate" : "Suspend"} ${nameOf(person)}`}
                          // Only an owner suspends an owner, and nobody an admin by configuration.
                          disabled={
                            busy ||
                            (!person.suspended &&
                              (person.configuredAdmin ||
                                (owner && currentUser.data?.role !== "owner")))
                          }
                          onClick={() => {
                            // Suspending is asked about first. Reactivating ends nothing, so it applies at once.
                            if (person.suspended) {
                              setSuspended.mutate({
                                userId: person.id,
                                suspended: false,
                              });
                              return;
                            }
                            setSuspending(person);
                            setSuspendOpen(true);
                          }}
                          size="sm"
                          variant="outline"
                        >
                          {person.suspended ? "Reactivate" : "Suspend"}
                        </Button>
                      ) : null}
                      <Button
                        aria-label={`${person.revoked ? "Restore" : "Remove"} ${nameOf(person)}`}
                        disabled={
                          busy || isSelf || person.configuredAdmin || owner
                        }
                        onClick={() => {
                          // Removing is asked about first. Restoring ends nothing, so it applies at once.
                          if (person.revoked) {
                            setAccess.mutate({
                              userId: person.id,
                              revoked: false,
                            });
                            return;
                          }
                          setRemoving(person);
                          setRemoveOpen(true);
                        }}
                        size="sm"
                        variant={person.revoked ? "outline" : "destructive"}
                      >
                        {person.revoked ? "Restore" : "Remove"}
                      </Button>
                      <Switch
                        aria-label={`Admin: ${person.email}`}
                        checked={isOrganizationAdmin(person.role)}
                        disabled={
                          busy || person.configuredAdmin || isSelf || owner
                        }
                        onCheckedChange={(checked) =>
                          setRole.mutate({
                            userId: person.id,
                            role: checked ? "admin" : "member",
                          })
                        }
                      />
                    </ItemActions>
                  </Item>
                  {refused ? (
                    <p
                      className="px-3 pb-2 text-destructive text-sm"
                      role="alert"
                    >
                      {failureSaid(refused)}
                    </p>
                  ) : null}
                  {index !== rows.length - 1 && <Separator />}
                </StaggerItem>
              );
            })}
          </PageRows>
        )}

        {/*
          Only when there is one. A button that says there is more when there is not is worse than
          no button, and this list ends for most deployments on the first page.
        */}
        {people.hasNextPage ? (
          <Button
            className="mt-4"
            disabled={people.isFetchingNextPage}
            onClick={() => people.fetchNextPage()}
            size="sm"
            variant="outline"
          >
            {people.isFetchingNextPage ? "Loading…" : "Show more"}
          </Button>
        ) : null}
        {creatingFor ? (
          <CreateWindowsComputerDialog
            onConfirm={() => {
              createWindows.mutate(creatingFor.id);
              setCreateOpen(false);
            }}
            onOpenChange={setCreateOpen}
            open={createOpen}
            person={creatingFor}
          />
        ) : null}
        {removing ? (
          <RemovePersonDialog
            onOpenChange={setRemoveOpen}
            open={removeOpen}
            organization={organization}
            person={removing}
          />
        ) : null}
        {suspending ? (
          <SuspendPersonDialog
            onOpenChange={setSuspendOpen}
            open={suspendOpen}
            person={suspending}
          />
        ) : null}
        {signingOut ? (
          <SignOutPersonDialog
            onOpenChange={setSignOutOpen}
            onSignedOut={(elsewhere) =>
              setSignedOut(
                elsewhere
                  ? `${nameOf(signingOut)} is signed out here. They're still signed in to another organization and can open this one from there. Suspend them to keep them out.`
                  : `${nameOf(signingOut)} is signed out of all devices.`,
              )
            }
            open={signOutOpen}
            person={signingOut}
          />
        ) : null}
      </PageSection>
      <SharedConversationsSection />
    </PageShell>
  );
}

/**
 * Asks before OpenBot makes somebody a Windows computer: it is a VM in the organization's own Azure
 * subscription, billed there from the moment it is made. Confirming starts it; a refusal shows on
 * the person's row, where the computer's state does.
 */
function CreateWindowsComputerDialog({
  onConfirm,
  onOpenChange,
  open,
  person,
}: {
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  person: Person;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Create a Windows computer for {nameOf(person)}?
          </DialogTitle>
          <DialogDescription>
            OpenBot makes a Windows VM for them in your Azure subscription,
            which is billed from now until it's removed. It connects by itself
            in a few minutes. Remove deletes it.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button onClick={onConfirm} size="sm">
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Asks before removing somebody's access, naming them and saying what ends, and then removes it.
 * A refusal stays in the dialog. Where everybody has an organization of their own (`organization`
 * given), what ends is their membership of this one; where OpenBot keeps one, it is OpenBot.
 */
function RemovePersonDialog({
  onOpenChange,
  open,
  organization,
  person,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  organization: string | undefined;
  person: Person;
}) {
  const remove = useMutation(setPersonAccessMutationOptions(queryClient));
  const { reset } = remove;
  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const confirm = async () => {
    try {
      await remove.mutateAsync({ userId: person.id, revoked: true });
    } catch {
      // The error is on the mutation and drawn below; staying open says "not done".
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Remove {nameOf(person)} from {organization ?? "OpenBot"}?
          </DialogTitle>
          {organization ? (
            <DialogDescription>
              They lose access to {organization}'s Bots and conversations, and
              the accounts they connected here are disconnected. They keep their
              account and any other organization they're in. Restore puts them
              back with their role and teams.
            </DialogDescription>
          ) : (
            <DialogDescription>
              They're signed out everywhere and can't sign in again. Their API
              keys, connector sign-ins and connected credentials stop working.
              They keep their record and history, and Restore lets them sign in
              again.
            </DialogDescription>
          )}
        </DialogHeader>
        {remove.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(remove.error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={() => {
              void confirm();
            }}
            size="sm"
            variant="destructive"
          >
            {remove.isPending ? "Removing…" : "Remove"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Asks before suspending somebody, and says what stops and what is kept. A refusal stays in the dialog. */
function SuspendPersonDialog({
  onOpenChange,
  open,
  person,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  person: Person;
}) {
  const suspend = useMutation(setPersonSuspendedMutationOptions(queryClient));
  return (
    <ConfirmPersonDialog
      action={["Suspend", "Suspending…"]}
      confirm={() =>
        suspend.mutateAsync({ userId: person.id, suspended: true })
      }
      onOpenChange={onOpenChange}
      open={open}
      title={`Suspend ${nameOf(person)}?`}
      write={suspend}
    >
      They lose access to this organization at once, in the browser, the apps
      and with their API keys, and their Bots stop working for them. Their
      connections, Bots, conversations and role are kept until you reactivate
      them.
    </ConfirmPersonDialog>
  );
}

/** Asks before signing somebody out of all their devices. A refusal stays in the dialog. */
function SignOutPersonDialog({
  onOpenChange,
  onSignedOut,
  open,
  person,
}: {
  onOpenChange: (open: boolean) => void;
  onSignedOut: (elsewhere: boolean) => void;
  open: boolean;
  person: Person;
}) {
  const signOut = useMutation(signOutPersonMutationOptions());
  return (
    <ConfirmPersonDialog
      action={["Sign out", "Signing out…"]}
      confirm={async () =>
        onSignedOut((await signOut.mutateAsync(person.id)).signedInElsewhere)
      }
      onOpenChange={onOpenChange}
      open={open}
      title={`Sign ${nameOf(person)} out of their devices?`}
      write={signOut}
    >
      Their browsers, phone app, OpenBot Desktop and command line are signed out
      of this organization. They can sign in again, and their API keys keep
      working. If they're in another organization too, they stay signed in there
      and can open this one from there. To keep them out, suspend them.
    </ConfirmPersonDialog>
  );
}

function ConfirmPersonDialog({
  action: [action, acting],
  children,
  confirm,
  onOpenChange,
  open,
  title,
  write,
}: {
  action: [string, string];
  children: ReactNode;
  confirm: () => Promise<unknown>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  title: string;
  write: { error: Error | null; isPending: boolean; reset: () => void };
}) {
  const { reset } = write;
  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        {write.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(write.error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={write.isPending}
            onClick={() => {
              // A refusal is on the write and drawn above; staying open says "not done".
              void confirm().then(
                () => onOpenChange(false),
                () => undefined,
              );
            }}
            size="sm"
            variant="destructive"
          >
            {write.isPending ? acting : action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function PeoplePageInEveryEdition() {
  return (
    <TeamPage
      description="Manage access for people who have signed in. Only admins can access the Admin pages."
      more="Here, you're the only person, and the admin."
      title="People"
    >
      <PeoplePage />
    </TeamPage>
  );
}
