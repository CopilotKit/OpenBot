import { dateTimeFormat } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";
import {
  IconDeviceDesktop,
  IconDeviceMobile,
  IconDevices,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { BrowserOnly } from "@/components/settings/api-keys";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { type DeviceKind, sessionDevice } from "@/lib/sessions/device";
import {
  signOutOtherSessionsMutationOptions,
  signOutSessionMutationOptions,
} from "@/lib/sessions/mutations";
import { SESSIONS_PATH, SESSIONS_TITLE } from "@/lib/sessions/paths";
import {
  type SignInSession,
  sessionListQueryOptions,
} from "@/lib/sessions/queries";
import { queryClient } from "@/query-client";

const day = dateTimeFormat({ dateStyle: "medium" });

/** A phone's mark for a phone or a tablet, a computer's for the rest, as Google and ChatGPT mark a device. */
const DEVICE_ICON: Record<DeviceKind, typeof IconDevices> = {
  computer: IconDeviceDesktop,
  phone: IconDeviceMobile,
  unknown: IconDevices,
};

/**
 * A session's second line: when it was last used, when it signed in, and the address it signed in
 * from where the API knows it. Only what the API answers (`Session`): no place is guessed from the
 * address. The current one is in use by this very page, so it is "Active now".
 *
 * The space before each dot doesn't break, so at phone width a wrapped line never starts with one.
 */
export function sessionDescription(session: SignInSession): string {
  return [
    session.current
      ? "Active now"
      : `Last active ${relativeTime(session.lastActiveAt)}`,
    `Signed in ${day.format(new Date(session.createdAt))}`,
    ...(session.ipAddress ? [session.ipAddress] : []),
  ].join(" · ");
}

/**
 * Settings → Where you're signed in: every browser and device signed in to the person's account,
 * this one first and marked "This device", with Sign out on each of the others and Sign out of all
 * other devices under them.
 *
 * As the leaders have it (ChatGPT, Notion, Linear, Claude): a row names the browser and the system
 * it runs on, and when it was last active; signing another one out asks first, in a dialog, because
 * that browser is signed out at once. This device has no Sign out here: the app's own Sign out does
 * that, and also clears what this window keeps.
 *
 * Two answers from the API are not failures and read as a sentence, as on API keys: an OpenBot with
 * no sign-in has nowhere to be signed in, and OpenBot Desktop connected to an OpenBot elsewhere is
 * sent to the browser, because only a person signed in on the web can see this list.
 */
export function SessionsPage() {
  const list = useQuery(sessionListQueryOptions());
  const others =
    list.data?.state === "ready"
      ? list.data.sessions.filter((session) => !session.current)
      : [];
  return (
    <PageShell
      description="Sign out of any browser or device you don't use or don't recognize."
      title={SESSIONS_TITLE}
    >
      {/* One section, so it carries no heading: the page title already names it. */}
      <PageSection>
        {list.isPending ? null : list.error ? (
          <p className="text-destructive text-sm" role="alert">
            {loadFailure(
              list.error,
              "Couldn't load where you're signed in. Try again in a moment.",
            )}
          </p>
        ) : list.data.state === "unavailable" ? (
          <PageEmpty
            icon={IconDevices}
            title="Sign-in isn't available on this OpenBot"
          >
            This OpenBot runs on one computer for one person and has no sign-in.
          </PageEmpty>
        ) : list.data.state === "browser-only" ? (
          <BrowserOnly
            icon={IconDevices}
            path={SESSIONS_PATH}
            title="See this in your browser"
          >
            See where you're signed in from OpenBot in your browser.
          </BrowserOnly>
        ) : list.data.sessions.length === 0 ? (
          <PageEmpty icon={IconDevices} title="No sign-ins to show">
            Browsers and devices you sign in on appear here.
          </PageEmpty>
        ) : (
          <>
            <PageRows>
              {list.data.sessions.map((session, index) => (
                <Fragment key={session.id}>
                  {index > 0 ? <Separator /> : null}
                  <SessionRow session={session} />
                </Fragment>
              ))}
            </PageRows>
            {others.length > 0 ? <SignOutOthers others={others} /> : null}
          </>
        )}
      </PageSection>
    </PageShell>
  );
}

/**
 * One browser or device. This one is marked and has nothing to press; any other has its own Sign
 * out, asked first in a dialog and pending for this row alone. A refusal is said in the dialog,
 * where the person asked.
 */
function SessionRow({ session }: { session: SignInSession }) {
  const [asking, setAsking] = useState(false);
  const signOut = useMutation(signOutSessionMutationOptions(queryClient));
  const device = sessionDevice(session.userAgent);
  const Icon = DEVICE_ICON[device.kind];
  const descriptionId = useId();
  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <Icon />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>
            <span className="truncate">{device.name}</span>
            {session.current ? (
              <Badge variant="secondary">This device</Badge>
            ) : null}
          </ItemTitle>
          <ItemDescription id={descriptionId}>
            {sessionDescription(session)}
          </ItemDescription>
        </ItemContent>
        {session.current ? null : (
          <ItemActions>
            <Button
              aria-describedby={descriptionId}
              aria-label={`Sign out ${device.name}`}
              disabled={signOut.isPending}
              onClick={() => {
                signOut.reset();
                setAsking(true);
              }}
              size="sm"
              variant="outline"
            >
              {signOut.isPending ? "Signing out…" : "Sign out"}
            </Button>
          </ItemActions>
        )}
      </Item>
      {session.current ? null : (
        <SignOutConfirm
          action="Sign out"
          error={signOut.error}
          onConfirm={() =>
            signOut.mutate(session.id, { onSuccess: () => setAsking(false) })
          }
          onOpenChange={setAsking}
          open={asking}
          pending={signOut.isPending}
          pendingAction="Signing out…"
          title={`Sign out ${device.name}?`}
        >
          <p>
            It's signed out right away. Whoever uses it has to sign in to
            OpenBot again.
          </p>
        </SignOutConfirm>
      )}
    </>
  );
}

/**
 * Sign out of every other browser and device at once, keeping this one, as Notion, Linear and
 * Slack do. Asked first, in a dialog that says how many. Offered only while there is another.
 */
function SignOutOthers({ others }: { others: SignInSession[] }) {
  const [asking, setAsking] = useState(false);
  const signOut = useMutation(signOutOtherSessionsMutationOptions(queryClient));
  const count =
    others.length === 1
      ? "1 other browser or device"
      : `${others.length} other browsers and devices`;
  return (
    <>
      <Button
        className="mt-3"
        disabled={signOut.isPending}
        onClick={() => {
          signOut.reset();
          setAsking(true);
        }}
        variant="outline"
      >
        {signOut.isPending ? "Signing out…" : "Sign out of all other devices"}
      </Button>
      <SignOutConfirm
        action="Sign out"
        error={signOut.error}
        onConfirm={() =>
          signOut.mutate(
            others.map((session) => session.id),
            { onSuccess: () => setAsking(false) },
          )
        }
        onOpenChange={setAsking}
        open={asking}
        pending={signOut.isPending}
        pendingAction="Signing out…"
        title="Sign out of all other devices?"
      >
        <p>
          {count} {others.length === 1 ? "is" : "are"} signed out right away.
          You stay signed in here.
        </p>
      </SignOutConfirm>
    </>
  );
}

/**
 * Asked before a sign-out, in the shape every destructive confirm in OpenBot takes (API keys'
 * Revoke): the question as the title, what stops working in the body, focus on Cancel so a stray
 * Enter never signs anybody out, a danger button named for the action, and a refusal said inside
 * the dialog, which stays open. Same props as the shared confirm dialog, so it can take its place.
 */
function SignOutConfirm({
  open,
  onOpenChange,
  title,
  children,
  action,
  pendingAction,
  pending,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  action: string;
  pendingAction: string;
  pending: boolean;
  error?: { readonly message: string } | null | undefined;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent initialFocus={cancel}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 text-sm">
          {children}
          {error ? (
            <p className="text-destructive" role="alert">
              {failureSaid(error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            ref={cancel}
            size="sm"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button
            disabled={pending}
            onClick={onConfirm}
            size="sm"
            variant="destructive"
          >
            {pending ? pendingAction : action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
