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
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import type {
  SupportAccessDuration,
  SupportEntry,
  SupportGrant,
} from "@/lib/api/generated/model";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  turnOffSupportAccessMutationOptions,
  turnOnSupportAccessMutationOptions,
} from "@/lib/support-access/mutations";
import { supportAccessQueryOptions } from "@/lib/support-access/queries";
import {
  DEFAULT_SUPPORT_DURATION,
  durationWords,
  endedWords,
  isSupportDuration,
  SUPPORT_ACCESS_SENTENCE,
  SUPPORT_ACCESS_TITLE,
  SUPPORT_CAN,
  SUPPORT_DURATIONS,
  whenWords,
} from "@/lib/support-access/words";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/support-access")({
  component: SupportAccessPage,
});

/**
 * Admin, Support access: an admin lets OpenBot by CopilotKit support into the organization for a set
 * time (4 hours, 24 hours or 7 days, 24 hours offered first), turns it off whenever they like, and sees
 * each time it was on and which support staff came in under it, when, and how it ended.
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
  const [duration, setDuration] = useState<SupportAccessDuration>(
    DEFAULT_SUPPORT_DURATION,
  );
  const failure = turnOn.error ?? turnOff.error;

  if (!offered)
    return (
      <PageShell title={SUPPORT_ACCESS_TITLE}>
        <PageEmpty icon={IconLifebuoy} title="Not available here">
          Support access isn't offered to your organization.
        </PageEmpty>
      </PageShell>
    );

  return (
    <PageShell
      description={SUPPORT_ACCESS_SENTENCE}
      title={SUPPORT_ACCESS_TITLE}
    >
      {access.isPending ? null : access.error ? (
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
                  duration={duration}
                  onDuration={setDuration}
                  onTurnOn={() => turnOn.mutate(duration)}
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

/** Support access is off: how long to turn it on for, and Turn on. */
function OffRows({
  duration,
  busy,
  onDuration,
  onTurnOn,
}: {
  duration: SupportAccessDuration;
  busy: boolean;
  onDuration: (duration: SupportAccessDuration) => void;
  onTurnOn: () => void;
}) {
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
          <Button disabled={busy} onClick={onTurnOn} size="sm">
            {busy ? "Turning on…" : "Turn on"}
          </Button>
        </ItemActions>
      </Item>
      <Separator />
      <Item size="sm">
        <ItemContent>
          <ItemTitle id="support-access-length">How long</ItemTitle>
          <ItemDescription className="line-clamp-none">
            It turns off by itself after this, or when you turn it off.
          </ItemDescription>
        </ItemContent>
        <ItemFooter>
          <RadioGroup
            aria-labelledby="support-access-length"
            className="flex flex-wrap gap-4"
            disabled={busy}
            onValueChange={(next) => {
              if (isSupportDuration(next)) onDuration(next);
            }}
            value={duration}
          >
            {SUPPORT_DURATIONS.map((choice) => (
              <Label
                className="flex items-center gap-2 font-normal text-sm"
                htmlFor={`support-access-${choice.value}`}
                key={choice.value}
              >
                <RadioGroupItem
                  id={`support-access-${choice.value}`}
                  value={choice.value}
                />
                {choice.label}
              </Label>
            ))}
          </RadioGroup>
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

/** One time support access was on: for how long, who turned it on, how it ended, who came in. */
function GrantRow({ grant }: { grant: SupportGrant }) {
  const live = !grant.endedAt;
  const length = durationWords(grant.duration);
  return (
    <Item data-support-grant={grant.id} size="sm">
      <ItemContent>
        <ItemTitle>
          {length ? `On for ${length}` : "On"}, from{" "}
          {whenWords(grant.turnedOnAt)}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          Turned on by {grant.turnedOnBy.name}.{" "}
          {live ? `Ends ${whenWords(grant.expiresAt)}.` : endedSentence(grant)}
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
