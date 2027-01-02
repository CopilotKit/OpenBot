import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { IconLifebuoy } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import type { SupportEntry, SupportGrant } from "@/lib/api/generated/model";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  turnOffSupportAccessMutationOptions,
  turnOnSupportAccessMutationOptions,
} from "@/lib/support-access/mutations";
import { supportAccessQueryOptions } from "@/lib/support-access/queries";
import {
  DEFAULT_SUPPORT_LENGTH_MS,
  durationWords,
  endedWords,
  fromLocalInput,
  localInput,
  SUPPORT_ACCESS_SENTENCE,
  SUPPORT_ACCESS_TITLE,
  SUPPORT_CAN,
  whenWords,
} from "@/lib/support-access/words";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/support-access")({
  component: SupportAccessPage,
});

/**
 * Admin, Support access: an admin lets OpenBot by CopilotKit support into the organization until a
 * date and time they pick (24 hours from now offered first, up to the latest end the server says),
 * turns it off whenever they like, and sees each time it was on, when it was set to end, and which
 * support staff came in under it, when, and how it ended.
 *
 * PICKING THE END (searched 31 Dec 2026). Google Cloud's Access Approval has the approver pick the date
 * and time access ends (docs.cloud.google.com/assured-workloads/access-approval/docs/approve-requests);
 * the field is the browser's own date and time picker, as the audit log's filters use.
 *
 * HOW THE LEADERS DO IT (searched 16 Dec 2026). The customer's admin switches support access on for a
 * set time, can take it back at any time, and it ends by itself: Okta's "Give access to Okta Support"
 * gives 24 hours (help.okta.com/en-us/content/topics/settings/settings-support-access.htm); Zendesk's
 * Account assumption offers a duration from one day up, under Admin Center, Security
 * (support.zendesk.com/hc/en-us/articles/4408832533274). Salesforce records each "log in as" in the
 * customer's Setup Audit Trail.
 *
 * Only where Bot admin is offered (`useBotAdmin`), and only to an admin of the organization, as every
 * Admin page is (`admin/route.tsx`). Outside the gate the server answers 403 BOT_ADMIN_OFF, so the page
 * says it isn't available without asking.
 */
export function SupportAccessPage() {
  const offered = useBotAdmin();
  const access = useQuery({ ...supportAccessQueryOptions(), enabled: offered });
  const turnOn = useMutation(turnOnSupportAccessMutationOptions(queryClient));
  const turnOff = useMutation(turnOffSupportAccessMutationOptions(queryClient));
  const [ends, setEnds] = useState(() =>
    localInput(new Date(Date.now() + DEFAULT_SUPPORT_LENGTH_MS)),
  );
  const failure = turnOn.error ?? turnOff.error;

  if (!offered)
    return (
      <PageShell title={SUPPORT_ACCESS_TITLE}>
        <PageEmpty icon={IconLifebuoy} title="Not available here">
          Support access isn't available here.
        </PageEmpty>
      </PageShell>
    );

  return (
    <PageShell
      description={SUPPORT_ACCESS_SENTENCE}
      title={SUPPORT_ACCESS_TITLE}
    >
      {access.isPending ? (
        <NotReadYet
          loading="Loading support access"
          read={access}
          said="Couldn't load support access. Try again in a moment."
        />
      ) : access.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            access.error,
            "Couldn't load support access. Try again in a moment.",
          )}
        </p>
      ) : (
        <>
          <PageSection description={SUPPORT_CAN} title="Access">
            <PageRows>
              {access.data.state === "on" && access.data.current ? (
                <OnRow
                  busy={turnOff.isPending}
                  grant={access.data.current}
                  onTurnOff={() => turnOff.mutate()}
                />
              ) : (
                <OffRows
                  busy={turnOn.isPending}
                  ends={ends}
                  onEnds={setEnds}
                  onTurnOn={(expiresAt) => turnOn.mutate(expiresAt)}
                  {...(access.data.earliestExpiresAt
                    ? { earliest: access.data.earliestExpiresAt }
                    : {})}
                  {...(access.data.latestExpiresAt
                    ? { latest: access.data.latestExpiresAt }
                    : {})}
                />
              )}
            </PageRows>
            {failure ? (
              <p className="mt-3 text-destructive text-sm" role="alert">
                {failureSaid(failure)}
              </p>
            ) : null}
          </PageSection>
          <History
            grants={[
              ...(access.data.state === "on" && access.data.current
                ? [access.data.current]
                : []),
              ...access.data.recent,
            ]}
          />
        </>
      )}
    </PageShell>
  );
}

/** Support access is on: until when, who turned it on, and Turn off. */
function OnRow({
  grant,
  busy,
  onTurnOff,
}: {
  grant: SupportGrant;
  busy: boolean;
  onTurnOff: () => void;
}) {
  return (
    <Item data-support-access="on" size="sm">
      <ItemContent>
        <ItemTitle>
          {SUPPORT_ACCESS_TITLE}
          <Badge variant="warning">On</Badge>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {`On until ${whenWords(grant.expiresAt)}, turned on by ${grant.turnedOnBy.name}. It turns off by itself then.`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button disabled={busy} onClick={onTurnOff} size="sm" variant="outline">
          {busy ? "Turning off…" : "Turn off"}
        </Button>
      </ItemActions>
    </Item>
  );
}

/**
 * Support access is off: when it ends, and Turn on. The end is a date and time in this browser's own
 * time, 24 hours from now at first, held to the earliest and latest end the server said; an end
 * outside them is said under the field and never sent.
 */
function OffRows({
  ends,
  earliest,
  latest,
  busy,
  onEnds,
  onTurnOn,
}: {
  ends: string;
  earliest?: string;
  latest?: string;
  busy: boolean;
  onEnds: (ends: string) => void;
  onTurnOn: (expiresAt: string) => void;
}) {
  const picked = fromLocalInput(ends);
  const tooSoon =
    picked && earliest ? picked.getTime() < Date.parse(earliest) : false;
  const tooLate =
    picked && latest ? picked.getTime() > Date.parse(latest) : false;
  const problem = !picked
    ? "Pick a date and time."
    : tooSoon && earliest
      ? `Pick an end no earlier than ${whenWords(earliest)}.`
      : tooLate && latest
        ? `Pick an end no later than ${whenWords(latest)}.`
        : undefined;
  return (
    <>
      <Item data-support-access="off" size="sm">
        <ItemContent>
          <ItemTitle>
            {SUPPORT_ACCESS_TITLE}
            <Badge variant="muted">Off</Badge>
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            Support can't enter your organization.
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            disabled={busy || problem !== undefined}
            onClick={() => {
              if (picked && !problem) onTurnOn(picked.toISOString());
            }}
            size="sm"
          >
            {busy ? "Turning on…" : "Turn on"}
          </Button>
        </ItemActions>
      </Item>
      <Separator />
      <Item size="sm">
        <ItemContent>
          <ItemTitle>
            <Label htmlFor="support-access-ends">Ends</Label>
          </ItemTitle>
          <ItemDescription
            className="line-clamp-none"
            id="support-access-ends-help"
          >
            It turns off by itself then, or when you turn it off.
            {latest ? ` Up to ${whenWords(latest)}.` : ""}
          </ItemDescription>
        </ItemContent>
        <ItemFooter className="flex-col items-stretch gap-2">
          <Input
            aria-describedby={
              problem
                ? "support-access-ends-help support-access-ends-problem"
                : "support-access-ends-help"
            }
            aria-invalid={problem ? true : undefined}
            className="w-full sm:w-64"
            disabled={busy}
            id="support-access-ends"
            {...(earliest ? { min: localInput(new Date(earliest)) } : {})}
            {...(latest ? { max: localInput(new Date(latest)) } : {})}
            onChange={(event) => onEnds(event.target.value)}
            type="datetime-local"
            value={ends}
          />
          {problem ? (
            <p
              className="text-destructive text-sm"
              id="support-access-ends-problem"
            >
              {problem}
            </p>
          ) : null}
        </ItemFooter>
      </Item>
    </>
  );
}

/** Each time support access was on, newest first, with the staff who came in under it. */
function History({ grants }: { grants: readonly SupportGrant[] }) {
  return (
    <PageSection
      count={grants.length}
      description="Each time support access was on, and who from support came in."
      title="History"
    >
      {grants.length === 0 ? (
        <PageEmpty icon={IconLifebuoy} title="Never turned on">
          Each time you turn support access on, it's listed here.
        </PageEmpty>
      ) : (
        <PageRows>
          {grants.map((grant, index) => (
            <div key={grant.id}>
              <GrantRow grant={grant} />
              {index !== grants.length - 1 ? <Separator /> : null}
            </div>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/**
 * One time support access was on: from when until the end it was set to, who turned it on, how it
 * ended, who came in. A grant from an older app also says its length.
 */
function GrantRow({ grant }: { grant: SupportGrant }) {
  const live = !grant.endedAt;
  const length = durationWords(grant.duration);
  return (
    <Item data-support-grant={grant.id} size="sm">
      <ItemContent>
        <ItemTitle>
          {length
            ? `On for ${length}, from ${whenWords(grant.turnedOnAt)}`
            : `On from ${whenWords(grant.turnedOnAt)} until ${whenWords(grant.expiresAt)}`}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          Turned on by {grant.turnedOnBy.name}.{" "}
          {live
            ? `Ends ${whenWords(grant.expiresAt)}.`
            : grant.endReason === "expired"
              ? endedSentence(grant)
              : `Set to end ${whenWords(grant.expiresAt)}. ${endedSentence(grant)}`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {live ? (
          <Badge variant="warning">On</Badge>
        ) : (
          <Badge variant="muted">{endedWords(grant.endReason)}</Badge>
        )}
      </ItemActions>
      <ItemFooter className="flex-col items-stretch gap-2">
        {grant.entries.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Nobody from support came in.
          </p>
        ) : (
          <ul
            aria-label={`Who came in, ${whenWords(grant.turnedOnAt)}`}
            className="flex flex-col gap-2"
          >
            {grant.entries.map((entry) => (
              <EntryLine entry={entry} key={entry.id} />
            ))}
          </ul>
        )}
      </ItemFooter>
    </Item>
  );
}

function endedSentence(grant: SupportGrant): string {
  const at = grant.endedAt
    ? whenWords(grant.endedAt)
    : whenWords(grant.expiresAt);
  switch (grant.endReason) {
    case "turned-off":
      return grant.endedBy
        ? `Turned off by ${grant.endedBy.name} on ${at}.`
        : `Turned off on ${at}.`;
    case "exited":
      return `Ended on ${at}, when support left.`;
    case "expired":
      return `Ran out on ${at}.`;
    default:
      return `Ended on ${at}.`;
  }
}

/** One support staff member who came in: a person's circle, their name and email, when, how it ended. */
function EntryLine({ entry }: { entry: SupportEntry }) {
  return (
    <li className="flex items-center gap-3" data-support-entry={entry.id}>
      <PersonAvatar
        className="size-6"
        person={{ name: entry.staffName, email: entry.staffEmail, image: null }}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          {entry.staffName}{" "}
          <span className="text-muted-foreground">{entry.staffEmail}</span>
        </p>
        <p className="text-muted-foreground text-xs">
          Came in {whenWords(entry.enteredAt)}
          {entry.endedAt
            ? `. ${endedWords(entry.endReason)} ${whenWords(entry.endedAt)}.`
            : ". Still in."}
        </p>
      </div>
    </li>
  );
}
