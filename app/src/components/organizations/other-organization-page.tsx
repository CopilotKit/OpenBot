import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useCanGoBack,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import {
  FirstVisitActions,
  GateCard,
  GateHeading,
} from "@/components/onboarding/first-visit";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useGateRedesign } from "@/lib/deployment/gate-redesign";
import { failureSaid } from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import {
  ACCESS_LOST_LINE,
  ASK_LINE,
  ASK_TITLE,
  MESSAGE_LABEL,
  MESSAGE_MAX,
  MESSAGE_PLACEHOLDER,
  SENT_LINE,
  SENT_TITLE,
} from "@/lib/organizations/join-requests";
import {
  linkedOrganizationOf,
  linkNamesOtherOrganization,
} from "@/lib/organizations/link-organization";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";
import { cn } from "@/lib/utils";
import { type AskToJoin, useAskToJoin } from "./ask-to-join";
import { OrganizationAvatar } from "./organization-avatar";
import { useSwitchOrganization } from "./use-switch-organization";

/**
 * Pages that say an organization the person isn't in in their own words: a Bot's link
 * (`/channel/new?agent=`) says how to be let in.
 */
const SAYS_IT_ITSELF = new Set(["/channel/new"]);

/**
 * In place of any signed-in page whose address names an organization the person isn't in
 * (`?organization=`, which the server puts on every notification and link): a plain page that says
 * so, with the way home, never a page of the organization they work in that can't find what the link
 * points to. The signed-in gate has already moved them to one of theirs that a link names
 * (lib/organizations/link-organization.ts), so a name still in the address is one it couldn't follow.
 */
export function OtherOrganizationGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const linked = linkedOrganizationOf(location.search ?? {});
  const own = useQuery({
    ...ownOrganizationsQueryOptions(),
    enabled: linked !== undefined,
  }).data;
  const here = useCurrentOrganizationId();
  if (
    !SAYS_IT_ITSELF.has(location.pathname) &&
    linkNamesOtherOrganization(linked, own, here)
  )
    // Keyed by the link's organization: a link to another one starts the page, and any ask, afresh.
    return <OtherOrganizationPage key={linked} />;
  return children;
}

/** What the page says, in either design. */
const TITLE = "You're not in that organization";

/**
 * The page for a link into an organization the person isn't in, in the layout of the app's other
 * page about organizations (`NoOrganizationPage`). Being sent a link isn't joining its organization,
 * as on Slack and Teams, so it says how to be let in: ask its admins from here (`useAskToJoin`), or
 * ask whoever sent it for an invitation.
 *
 * In the new design it is the access-lost state the design asks for (Sign-in, first run & deep
 * links: "Keep a readable access-lost state without cached protected content. Offer switch, request
 * or return"; Privacy: "Do not confirm existence. Offer Request access only if eligible"). Anybody
 * signed in who holds a link may ask, and the server answers them the same whether or not the
 * organization exists, so offering it confirms nothing.
 */
export function OtherOrganizationPage() {
  const linked = linkedOrganizationOf(useLocation().search ?? {});
  const ask = useAskToJoin(linked);
  const formId = useId();
  if (useGateRedesign()) return <AccessLostCard ask={ask} />;
  const sent = ask.phase === "sent";
  return (
    <div
      className="flex min-h-dvh w-full flex-col items-center"
      data-slot="other-organization"
    >
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1
          className="mt-8 text-center font-medium text-2xl tracking-tight outline-none"
          data-ask-heading=""
          tabIndex={-1}
        >
          {sent ? SENT_TITLE : ask.phase === "writing" ? ASK_TITLE : TITLE}
        </h1>
        <p
          className="mt-3 text-pretty text-center text-muted-foreground text-sm"
          role="status"
        >
          {sent
            ? SENT_LINE
            : ask.phase === "writing"
              ? ASK_LINE
              : ACCESS_LOST_LINE}
        </p>
        {ask.phase === "writing" ? (
          <form
            className="mt-6 flex w-full flex-col gap-2"
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              ask.send();
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-message`}>
                {MESSAGE_LABEL}
              </FieldLabel>
              <Textarea
                data-ask-message=""
                disabled={ask.pending}
                id={`${formId}-message`}
                maxLength={MESSAGE_MAX}
                onChange={(event) => ask.type(event.target.value)}
                placeholder={MESSAGE_PLACEHOLDER}
                rows={3}
                value={ask.message}
              />
            </Field>
            {ask.error ? (
              <p className="text-pretty text-destructive text-sm" role="alert">
                {failureSaid(ask.error)}
              </p>
            ) : null}
          </form>
        ) : null}
        <div className="mt-6 flex w-full flex-col gap-2">
          {ask.phase === "writing" ? (
            <>
              {/* Keyed apart from Request access: reused in place, the press that opened the ask
                  found a submit button when it finished, and sent the ask before a word was typed. */}
              <Button
                className="h-10 w-full tracking-tight"
                disabled={ask.pending}
                form={formId}
                key="send-request"
                size="lg"
                type="submit"
              >
                {ask.pending ? "Sending…" : "Send request"}
              </Button>
              <Button
                className="h-10 w-full tracking-tight"
                onClick={ask.cancel}
                size="lg"
                type="button"
                variant="outline"
              >
                Cancel
              </Button>
            </>
          ) : (
            <>
              {ask.offered && !sent ? (
                <Button
                  className="h-10 w-full tracking-tight"
                  key="request-access"
                  onClick={ask.open}
                  size="lg"
                  type="button"
                >
                  Request access
                </Button>
              ) : null}
              {/* A link that looks like a button: it goes somewhere, so it is a link to assistive technology too. */}
              <Link
                className={cn(
                  buttonVariants({ size: "lg", variant: "outline" }),
                  "h-10 w-full tracking-tight",
                )}
                to="/"
              >
                Go home
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * ACCESS LOST, IN THE NEW DESIGN: the first visit's card, never the signed-in rails (`GateCard`).
 *
 * It says only what the person already knows: the link is to an organization they aren't in. The
 * organization the link names is never shown, and nothing of what it points to was read (the
 * signed-in gate stopped at the address, and the server answers nobody outside an organization for
 * its items), so the card can't leak what's behind it. Notion, Google Docs and ChatGPT do the same:
 * a page you can't open says so, with a way to another account or back, and nothing of the page.
 *
 * The ways on: Request access, which opens the ask in the card (`useAskToJoin`); each of the
 * person's own organizations (when they have more than one), where choosing one works in it and goes
 * home, as the account menu's switch does (`useSwitchOrganization`); Go back, when there is somewhere
 * to go back to; and Go home, as today.
 *
 * The ask is the design's request form (a message, then the one button, Cancel beside it), drawn in
 * the card's own field and footer. Once sent the card says "Request sent" and the way home.
 */
function AccessLostCard({ ask }: { ask: AskToJoin }) {
  const own = useQuery(ownOrganizationsQueryOptions()).data;
  const here = useCurrentOrganizationId();
  const switching = useSwitchOrganization();
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const formId = useId();
  const mine = own?.organizations ?? [];
  if (ask.phase === "writing")
    return (
      <GateCard name="access-lost">
        <GateHeading lead={ASK_LINE} title={ASK_TITLE} />
        <form
          data-ask-to-join=""
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            ask.send();
          }}
        >
          <label data-slot="field-label" htmlFor={`${formId}-message`}>
            {MESSAGE_LABEL}
          </label>
          <textarea
            data-ask-message=""
            disabled={ask.pending}
            id={`${formId}-message`}
            maxLength={MESSAGE_MAX}
            onChange={(event) => ask.type(event.target.value)}
            placeholder={MESSAGE_PLACEHOLDER}
            rows={3}
            value={ask.message}
          />
          {ask.error ? (
            <p className="fv-error fv-ask-error" role="alert">
              {failureSaid(ask.error)}
            </p>
          ) : null}
        </form>
        <FirstVisitActions>
          <Button
            disabled={ask.pending}
            onClick={ask.cancel}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            data-first-next=""
            disabled={ask.pending}
            form={formId}
            type="submit"
          >
            {ask.pending ? "Sending…" : "Send request"}
          </Button>
        </FirstVisitActions>
      </GateCard>
    );
  const sent = ask.phase === "sent";
  return (
    <GateCard name="access-lost">
      <GateHeading
        lead={sent ? SENT_LINE : ACCESS_LOST_LINE}
        title={sent ? SENT_TITLE : TITLE}
      />
      {ask.offered && !sent ? (
        <div className="fv-ways">
          <Button onClick={ask.open} type="button" variant="outline">
            Request access
          </Button>
        </div>
      ) : null}
      {mine.length > 1 ? (
        <nav aria-label="Your organizations" className="fv-choices">
          {mine.map((organization) => {
            const current = organization.id === here;
            return (
              <button
                aria-current={current ? "true" : undefined}
                data-organization-choice={organization.id}
                disabled={switching.pending}
                key={organization.id}
                onClick={() =>
                  current
                    ? void navigate({ to: "/" })
                    : switching.run(organization.id)
                }
                type="button"
              >
                <OrganizationAvatar organization={organization} />
                <span>{organization.name}</span>
                {current ? <small>Current</small> : null}
              </button>
            );
          })}
        </nav>
      ) : null}
      <FirstVisitActions>
        {canGoBack ? (
          <Button
            onClick={() => router.history.back()}
            type="button"
            variant="outline"
          >
            Go back
          </Button>
        ) : null}
        <Link
          className={buttonVariants()}
          data-first-next=""
          data-slot="button"
          to="/"
        >
          Go home
        </Link>
      </FirstVisitActions>
    </GateCard>
  );
}
