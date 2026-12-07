import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  type ComponentType,
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { IconArchive, IconTrash } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { LeaveOrganizationDialog } from "@/components/organizations/organization-settings-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  accountDeletionDeps,
  confirmingDeletion,
  deletionResumed,
  deletionToResume,
  rememberedReceipt,
  rememberReceipt,
  resumeDeletionAfterSignIn,
  showBeingDeleted,
  signOutAfterReceipt,
} from "@/lib/account-deletion/being-deleted";
import {
  deletesWhenSentAgain,
  requestAccountDeletionMutationOptions,
} from "@/lib/account-deletion/mutations";
import {
  ACCOUNT_DELETION_BLOCKED,
  type AccountDeletionBlocker,
  accountDeletionKeys,
  accountDeletionQueryOptions,
  beingDeletedNow,
  blockerWords,
  DELETE_PHRASE,
  deleteAgainSaid,
  offersAccountDeletion,
  olderOpenBot,
  reauthenticationRequired,
  sameEmail,
  samePhrase,
  settledByLeaving,
  settledInItsSettings,
  WINDOWS_COMPUTER_STILL_THERE,
} from "@/lib/account-deletion/queries";
import { signInAgainAtProvider } from "@/lib/account-deletion/reauthenticate";
import { receiptIdOf } from "@/lib/account-deletion/receipt";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { forgetSignedIn } from "@/lib/auth/was-signed-in";
import { ClientError } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { embedConfig } from "@/lib/embed/config";
import { markEmbeddedSignedOut } from "@/lib/embed/session";
import { failureSaid } from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { switchOrganizationMutationOptions } from "@/lib/organizations/mutations";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

const ORGANIZATION_SETTINGS = "/settings/organization";
const ADMIN_COMPUTERS = "/admin/computers";
const GENERAL_SETTINGS = "/settings";

/**
 * Back from signing in again to delete the account (lib/account-deletion/being-deleted.ts): sign-in lands
 * at home, and this takes the person on to General settings, where the delete dialog opens again.
 * The place is fixed here, never read from an address. Draws nothing.
 */
export function ResumeAccountDeletion() {
  const router = useRouter();
  // Once, as the signed-in app opens: never again while the person moves about it.
  useEffect(() => {
    if (!deletionToResume()) return;
    if (router.state.location.pathname !== GENERAL_SETTINGS)
      void router.navigate({ to: GENERAL_SETTINGS });
  }, [router]);
  return null;
}

/**
 * Settings, General, last: deleting the person's own account, as GitHub has it. The organizations
 * that stop it now come first (`blockers`, the server's verdict), each with what to do there: one
 * they are the only owner of opens its settings, where they make someone else an owner or delete
 * it; one with other owners they leave, here. With none left, Delete account opens the dialog that
 * says what goes and what stays, and asks for their email address and the phrase. Pressing it
 * deletes nothing: only the dialog's own Delete account does, at once.
 *
 * Nothing on an OpenBot older than the question, which can't delete an account, and nothing in the
 * personal edition, which has no account to delete and isn't asked.
 */
export function DeleteAccountSection() {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const offered =
    !capabilities.isPending && offersAccountDeletion(capabilities.data);
  const deletion = useQuery({
    ...accountDeletionQueryOptions(),
    enabled: offered,
  });
  const [open, setOpen] = useState(false);
  const blockers = deletion.data?.blockers ?? [];
  const unfinished = beingDeletedNow(deletion.data);

  // A deletion that stopped partway: the app is the being-deleted page from here (once the dialog,
  // if it is open, is done with: being-deleted.ts).
  useEffect(() => {
    if (unfinished) showBeingDeleted();
  }, [unfinished]);

  // Back from signing in again to delete the account: the dialog opens where they left it.
  // Taken once it is answered either way, so a failed read never sends them back here again.
  useEffect(() => {
    if (deletion.isPending || !deletionToResume()) return;
    deletionResumed();
    if (deletion.data?.blockers.length === 0) setOpen(true);
  }, [deletion.isPending, deletion.data]);

  if (!offered || deletion.isPending) return null;
  if (deletion.error && olderOpenBot(deletion.error)) return null;
  return (
    <PageSection
      description={
        blockers.length > 0
          ? "Before you can delete your account, sort out these organizations."
          : "Delete your account and everything that's only yours. It's deleted right away, and you can't undo it."
      }
      title="Delete account"
    >
      {deletion.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(deletion.error)}
        </p>
      ) : blockers.length > 0 ? (
        <PageRows>
          {blockers.map((blocker, index) => (
            <Fragment key={`${blocker.organizationId}:${blocker.reason}`}>
              <BlockerRow blocker={blocker} />
              {index !== blockers.length - 1 && <Separator />}
            </Fragment>
          ))}
        </PageRows>
      ) : null}
      <Button
        className="mt-4"
        disabled={!deletion.data || blockers.length > 0}
        onClick={() => setOpen(true)}
        variant="destructive"
      >
        Delete account
      </Button>
      <DeleteAccountDialog onOpenChange={setOpen} open={open} />
    </PageSection>
  );
}

/** One organization that stops the account being deleted, and the one thing to do there. */
function BlockerRow({ blocker }: { blocker: AccountDeletionBlocker }) {
  const [leaving, setLeaving] = useState(false);
  const adminThere = useAdminOf(blocker.organizationId);
  const organization = {
    id: blocker.organizationId,
    name: blocker.organizationName,
  };
  return (
    <Item size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle>
          <span className="truncate">{blocker.organizationName}</span>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {blockerWords(blocker)}
        </ItemDescription>
      </ItemContent>
      {/* Under the words on a phone, as on Organization's members: a button beside them squeezes them.
          A blocker with nothing to do here (a Windows computer, for somebody who isn't an admin there)
          has no actions at all, so its row keeps no empty line under the words. */}
      {settledInItsSettings(blocker) ? (
        <ItemActions className="max-sm:basis-full">
          <OpenInOrganization
            label="Open its settings"
            organizationId={blocker.organizationId}
            to={ORGANIZATION_SETTINGS}
          />
        </ItemActions>
      ) : blocker.reason === "windows_computer" ? (
        adminThere ? (
          <ItemActions className="max-sm:basis-full">
            <OpenInOrganization
              label="Open Computers"
              organizationId={blocker.organizationId}
              to={ADMIN_COMPUTERS}
            />
          </ItemActions>
        ) : null
      ) : settledByLeaving(blocker) ? (
        <ItemActions className="max-sm:basis-full">
          <Button onClick={() => setLeaving(true)} size="sm" variant="outline">
            Leave organization
          </Button>
          <LeaveOrganizationDialog
            onLeft={() =>
              void queryClient.invalidateQueries({
                queryKey: accountDeletionKeys.all,
              })
            }
            onOpenChange={setLeaving}
            open={leaving}
            organization={organization}
            returnTo="/settings"
          />
        </ItemActions>
      ) : null}
    </Item>
  );
}

/**
 * Whether the person is an admin (or the owner) of an organization, as the list of their
 * organizations says: Computers, where a Windows computer is removed or forgotten, is an admin's,
 * and sends anybody else home. Where OpenBot keeps one organization and lists none, the one they
 * work in, as they are signed in to it.
 */
function useAdminOf(organizationId: string): boolean {
  const mine = useQuery(ownOrganizationsQueryOptions()).data;
  const user = useQuery(currentUserQueryOptions()).data;
  const current = useCurrentOrganizationId();
  const listed = mine?.organizations.find((one) => one.id === organizationId);
  if (listed) return isOrganizationAdmin(listed.role);
  return organizationId === current && isOrganizationAdmin(user?.role);
}

/**
 * A page of an organization: its settings, where its owner makes someone else an owner or deletes
 * it, or Computers, where its admin removes or forgets a Windows computer. Both are the one the
 * person works in, so another one is switched to first, as the account menu switches.
 *
 * The page is opened once the switch has finished, never as the switch's `leave`: that runs before
 * the app changes over, so Admin's gate would read the person as they are in the organization being
 * left, and send somebody who is only a member there home.
 */
function OpenInOrganization({
  label,
  organizationId,
  to,
}: {
  label: string;
  organizationId: string;
  to: typeof ORGANIZATION_SETTINGS | typeof ADMIN_COMPUTERS;
}) {
  const navigate = useNavigate();
  const current = useCurrentOrganizationId();
  const open = () => navigate({ to });
  const switching = useMutation(switchOrganizationMutationOptions(queryClient));
  return (
    <div className="flex flex-col items-end gap-1 max-sm:items-start">
      <Button
        disabled={switching.isPending}
        onClick={() =>
          organizationId === current
            ? void open()
            : void switching.mutateAsync(organizationId).then(open, () => {
                // Said under the button, from the mutation's error.
              })
        }
        size="sm"
        variant="outline"
      >
        {switching.isPending ? "Opening…" : label}
      </Button>
      {switching.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(switching.error)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Says what deleting the account does, asks for the person's email address and the phrase (as
 * GitHub asks), and deletes it at once with its one Delete account, which waits for both to match.
 * Then the person is signed out and sent to sign-in: the account is gone. A session too old to
 * delete an account is offered Sign in again, which comes back to this dialog. A deletion that
 * stopped partway, or one another request is making right now, is said in the error line, and the
 * same Delete account sends it again. A sign-in the request ended (the account may be gone) is sent
 * to sign-in.
 *
 * Settings' and the being-deleted page's alike. Opened in Settings, being told the account is being
 * deleted waits until it closes (being-deleted.ts), so a refusal never takes away what was typed.
 * `onBeingDeletedPage`: opened from that page, which is already in place.
 */
export function DeleteAccountDialog({
  onBeingDeletedPage = false,
  onOpenChange,
  open,
}: {
  onBeingDeletedPage?: boolean;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const formId = useId();
  const user = useQuery(currentUserQueryOptions()).data;
  const email = user?.email;
  const request = useMutation(
    requestAccountDeletionMutationOptions(queryClient),
  );
  const { reset } = request;
  const signOutNow = useMutation(signOutMutationOptions(queryClient));
  const signOut = useSignOut();
  const navigate = useNavigate();
  // Signed in again at their provider without signing out, and back here (reauthenticate.ts); where
  // there is no provider to send them to, signed out to sign in again.
  const signInAgain = useMutation({
    mutationFn: async () => {
      resumeDeletionAfterSignIn();
      const started = user
        ? await signInAgainAtProvider(queryClient, user)
        : false;
      if (!started) signOut.run();
    },
  });
  const [typedEmail, setTypedEmail] = useState("");
  const [typedPhrase, setTypedPhrase] = useState("");
  const confirmed = sameEmail(typedEmail, email) && samePhrase(typedPhrase);
  const busy = request.isPending || signOutNow.isPending;
  const reauthenticate = reauthenticationRequired(request.error);

  // Each opening starts empty, and a refusal from the last one is not news about this one.
  useEffect(() => {
    if (open) {
      setTypedEmail("");
      setTypedPhrase("");
      reset();
    }
  }, [open, reset]);

  // Open in Settings: the being-deleted page waits for it to close (being-deleted.ts).
  useEffect(() => {
    if (onBeingDeletedPage || !open) return;
    confirmingDeletion(true);
    return () => confirmingDeletion(false);
  }, [onBeingDeletedPage, open]);

  const remove = () => {
    if (!confirmed || busy) return;
    request.mutate(
      { confirmEmail: typedEmail, confirmPhrase: typedPhrase },
      {
        onSuccess: async (deleted) => {
          onOpenChange(false);
          const receipt = deleted?.receipt;
          if (receipt) {
            // The server's own answer for this id, so the page shows it without asking again: the
            // window's sign-in is gone, and reading it again must not be what showing it turns on.
            queryClient.setQueryData(
              accountDeletionKeys.receipt(receipt.id),
              receipt,
            );
            openReceiptOfDeleted(navigate, receipt.id);
            return;
          }
          // An OpenBot from before receipts. Gone: nothing is left to be signed in to. Whatever the
          // sign-out says, sign-in is next.
          const out = await signOutNow
            .mutateAsync()
            .catch(() => ({ leaving: false }));
          if (!out.leaving) accountDeletionDeps.openSignIn(navigate);
        },
        onError: (error) => {
          const receiptId = receiptIdOf(error) ?? rememberedReceipt();
          rememberReceipt(receiptId);
          // Sent again by itself and still finishing (requestAccountDeletionMutationOptions): the
          // being-deleted page shows what is done and what is still going, from its receipt, and
          // reads it again until it is finished. Nothing more to type here.
          if (receiptId && deletesWhenSentAgain(error)) {
            onOpenChange(false);
            showBeingDeleted();
            return;
          }
          // An organization, or a Windows computer in one, stops it: the section behind lists it
          // now, with what to do. A server from before it listed Windows computers sends no
          // blockers with that refusal, so the dialog stays open on its sentence instead.
          if (
            error instanceof ClientError &&
            (error.code === ACCOUNT_DELETION_BLOCKED ||
              (error.code === WINDOWS_COMPUTER_STILL_THERE &&
                Array.isArray(error.body?.blockers) &&
                error.body.blockers.length > 0))
          )
            onOpenChange(false);
          // The sign-in ended with the request, as it does once the account is gone: its receipt
          // when one is known (another request finished it, or an answer was lost on the way),
          // else sign-in.
          if (error instanceof ClientError && error.status === 401) {
            if (!receiptId) {
              accountDeletionDeps.openSignIn(navigate);
              return;
            }
            onOpenChange(false);
            openReceiptOfDeleted(navigate, receiptId);
          }
        },
      },
    );
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete your account?</DialogTitle>
          <DialogDescription>
            Your account is deleted right away. You can't undo this.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <div className="flex flex-col gap-3 text-sm">
            <WhatHappens icon={IconTrash} title="Deleted">
              <li>
                Your conversations, memory, Bots, skills and routines that are
                only yours.
              </li>
              <li>Your saved logins, connections, files and computer.</li>
            </WhatHappens>
            <WhatHappens icon={IconArchive} title="Kept, without your name">
              <li>
                Messages you sent in conversations others are in. They show as
                from Deleted user.
              </li>
              <li>Bots others use. They pass to the organization's owner.</li>
              <li>Security log entries, for 180 days.</li>
            </WhatHappens>
          </div>
          <form
            className="mt-5"
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              remove();
            }}
          >
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor={`${formId}-email`}>
                  Type your email address
                </FieldLabel>
                <Input
                  autoComplete="off"
                  autoFocus
                  disabled={busy}
                  id={`${formId}-email`}
                  onChange={(event) => {
                    setTypedEmail(event.target.value);
                    reset();
                  }}
                  spellCheck={false}
                  type="email"
                  value={typedEmail}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-phrase`}>
                  {/* One run of text: the label lays its children out with a gap between them. */}
                  <span>
                    Type <span className="font-semibold">{DELETE_PHRASE}</span>
                  </span>
                </FieldLabel>
                <Input
                  autoComplete="off"
                  disabled={busy}
                  id={`${formId}-phrase`}
                  onChange={(event) => {
                    setTypedPhrase(event.target.value);
                    reset();
                  }}
                  spellCheck={false}
                  value={typedPhrase}
                />
              </Field>
            </FieldGroup>
          </form>
        </DialogBody>
        {/* Outside the scrolling body, so a refusal is on screen however long the body is. */}
        {request.error ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-destructive text-sm" role="alert">
              {signInAgain.error
                ? failureSaid(signInAgain.error)
                : (deleteAgainSaid(request.error) ??
                  failureSaid(request.error))}
            </p>
            {reauthenticate ? (
              <Button
                disabled={signInAgain.isPending || signOut.pending}
                onClick={() => signInAgain.mutate()}
                size="sm"
                variant="outline"
              >
                {signInAgain.isPending || signOut.pending
                  ? "Opening sign-in…"
                  : "Sign in again"}
              </Button>
            ) : null}
          </div>
        ) : null}
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          {/* The one button that deletes, and only once both are typed. */}
          <Button
            disabled={!confirmed || busy}
            form={formId}
            size="sm"
            type="submit"
            variant="destructive"
          >
            {busy ? "Deleting…" : "Delete account"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The account is gone: its receipt next, in this window, and the sign-out once the person is done
 * with it there (Done). Nothing is left to be signed in to, so the next visit draws no app frame, and
 * embedded, nothing signs them back in from the host's assertion meanwhile.
 */
function openReceiptOfDeleted(
  navigate: ReturnType<typeof useNavigate>,
  receiptId: string,
) {
  if (embedConfig()) markEmbeddedSignedOut();
  forgetSignedIn();
  rememberReceipt(receiptId);
  signOutAfterReceipt();
  accountDeletionDeps.openReceipt(navigate, receiptId);
}

/**
 * One half of what deleting does: a heading and its list, on a muted fill (a card's colour is the
 * dialog's own, so it would not show).
 */
function WhatHappens({
  children,
  icon: Icon,
  title,
}: {
  children: ReactNode;
  icon: ComponentType<{ className?: string }>;
  title: string;
}) {
  return (
    <div className="rounded-lg bg-muted px-3 py-2.5">
      <p className="flex items-center gap-1.5 font-medium">
        <Icon className="size-4 text-muted-foreground" />
        {title}
      </p>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-muted-foreground">
        {children}
      </ul>
    </div>
  );
}
