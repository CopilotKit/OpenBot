import { appName } from "@openbot/shared/app-name";
import { eventName as eventWords } from "@openbot/shared/event-name";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { IconBolt, IconCheck, IconInfoCircle } from "@/components/icons";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  addEventMutationOptions,
  type EventDraft,
  testEventMutationOptions,
} from "@/lib/bot-proactivity/mutations";
import {
  botChecks,
  type EventWakeUpResponse,
  type EventWakeUpSource,
  type EventWakeUpSourceOption,
  type EventWakeUpTest,
  eventWakeUpSourcesQueryOptions,
} from "@/lib/bot-proactivity/queries";
import { failureSaid } from "@/lib/load-failure";
import { proactiveSettingsQueryOptions, watchedSubject } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { wakeUpLine } from "./wake-up-line";

/** As long as the API takes it (`CreateEventWakeUpRequest.condition`). */
const CONDITION_MAX = 500;

/** The senders that make their own signing secret, pasted here (`CreateEventWakeUpRequest.secret`). */
const PASTES_SECRET = new Set(["linear", "sentry", "pagerduty"]);

/** A source's key in the App select: the connected app's id for an app, else the sender. */
const sourceKey = (option: Pick<EventWakeUpSourceOption, "source" | "app">) =>
  option.source === "app" ? `app:${option.app}` : option.source;

/**
 * Add event: what wakes this Bot between its scheduled looks. Pick the app and its event, say in
 * plain words which of those events matter (optional), and Test it against the last few real events
 * of that kind before saving, to see which would have woken it and why. Grok Bot's routine triggers
 * with a semantic filter and Test run, Lindy's Smart Filter and dry run.
 *
 * Only what can send an event here is offered (`listEventWakeUpSources`), so the screen never offers
 * a source nothing sends.
 */
export function AddEventScreen({ agent }: { agent: AgentProfile }) {
  const id = useId();
  const navigate = useNavigate();
  const settings = useQuery(proactiveSettingsQueryOptions());
  const sources = useQuery(eventWakeUpSourcesQueryOptions());
  const test = useMutation(testEventMutationOptions());
  const add = useMutation(addEventMutationOptions(queryClient));
  const [key, setKey] = useState<string | null>(null);
  const [eventType, setEventType] = useState("");
  const [condition, setCondition] = useState("");
  const [secret, setSecret] = useState("");
  const [checkId, setCheckId] = useState<string | null>(null);
  const [saved, setSaved] = useState<EventWakeUpResponse | null>(null);
  const back = {
    params: { agentId: agent.id },
    to: "/bots/$agentId/proactivity",
  } as const;

  const failed = settings.error ?? sources.error;
  if (failed)
    return (
      <p className="mt-6 text-destructive text-sm" role="alert">
        {failureSaid(failed)}
      </p>
    );
  if (!settings.data)
    return (
      <NotReadYet
        className="mt-6"
        loading="Loading this Bot's checks"
        read={settings}
        rows={3}
        said="Couldn't load this Bot's checks. Try again in a moment."
      />
    );
  if (!sources.data)
    return (
      <NotReadYet
        className="mt-6"
        loading="Loading where events can come from"
        read={sources}
        rows={3}
        said="Couldn't load where events can come from. Try again in a moment."
      />
    );
  const { limits } = sources.data;
  if (saved) return <SendEventsHere back={back} saved={saved} />;

  const checks = botChecks(settings.data, agent.id);
  if (checks.length === 0)
    return (
      <PageSection>
        <PageEmpty
          action={
            <Button
              render={(props) => <Link {...back} {...props} />}
              size="sm"
              variant="outline"
            >
              Proactivity
            </Button>
          }
          icon={IconBolt}
          title="Turn proactivity on first"
        >
          An event wakes a proactive Bot between its looks. Turn it on from its
          Proactivity tab.
        </PageEmpty>
      </PageSection>
    );
  const available = sources.data.sources.filter((option) => option.available);
  if (available.length === 0)
    return (
      <PageSection>
        <PageEmpty
          action={
            <Button
              render={(props) => <Link to="/connections" {...props} />}
              size="sm"
              variant="outline"
            >
              Open Connectors
            </Button>
          }
          icon={IconBolt}
          title="Nothing can wake it yet"
        >
          Connect an account for a service that sends events, like Gmail, Slack
          or Google Calendar.
        </PageEmpty>
      </PageSection>
    );

  const source = available.find((option) => sourceKey(option) === key);
  // Each event in plain words, by the one naming rule (`shared/event-name.ts`), whatever the server
  // sent beside it: never Composio's own name for it ("New Gmail Message Received Trigger").
  const events = (source?.events ?? []).map((event) => ({
    ...event,
    eventName: eventWords(
      source?.app ?? null,
      event.eventType,
      event.eventName,
    ),
  }));
  const checkInId =
    checkId ?? (checks.find((check) => check.enabled) ?? checks[0]).id;
  const draft: EventDraft | null = source
    ? {
        checkInId,
        source: source.source as EventWakeUpSource,
        ...(source.app ? { app: source.app } : {}),
        eventType,
        condition,
        secret,
      }
    : null;
  const ready =
    draft !== null && (source?.source !== "app" || eventType.length > 0);
  const eventName =
    events.find((event) => event.eventType === eventType)?.eventName ??
    eventWords(
      source?.source === "app"
        ? (source.app ?? null)
        : (source?.source ?? null),
      eventType || "*",
    );
  const changeDraft = () => test.reset();

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft || !ready) return;
        add.mutate(draft, {
          onSuccess: (answer) => {
            if (answer.eventWakeUp.address || answer.secret) setSaved(answer);
            else void navigate(back);
          },
        });
      }}
    >
      <PageCard
        footer={
          <>
            <Button
              render={(props) => <Link {...back} {...props} />}
              size="sm"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={!ready || test.isPending}
              onClick={() => draft && test.mutate(draft)}
              size="sm"
              type="button"
              variant="outline"
            >
              {test.isPending ? "Testing…" : "Test"}
            </Button>
            <Button disabled={!ready || add.isPending} size="sm" type="submit">
              {add.isPending ? "Adding…" : "Add event"}
            </Button>
          </>
        }
      >
        <FieldGroup>
          {checks.length > 1 ? (
            <Field>
              <FieldLabel htmlFor={`${id}-focus`}>Focus</FieldLabel>
              <Select
                items={checks.map((check) => ({
                  value: check.id,
                  label:
                    watchedSubject(check.subject, agent.name) ||
                    "Everything it can read",
                }))}
                onValueChange={(next) => {
                  if (next) setCheckId(next);
                  changeDraft();
                }}
                value={checkInId}
              >
                <SelectTrigger className="w-full" id={`${id}-focus`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {checks.map((check) => (
                    <SelectItem key={check.id} value={check.id}>
                      {watchedSubject(check.subject, agent.name) ||
                        "Everything it can read"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>
                The focus it looks at when the event wakes it.
              </FieldDescription>
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${id}-app`}>Event source</FieldLabel>
            <Select
              items={available.map((option) => ({
                value: sourceKey(option),
                label: option.name,
              }))}
              onValueChange={(next) => {
                setKey(next);
                setEventType("");
                changeDraft();
              }}
              value={key}
            >
              <SelectTrigger className="w-full" id={`${id}-app`}>
                <SelectValue placeholder="Pick a source" />
              </SelectTrigger>
              <SelectContent>
                {available.map((option) => (
                  <SelectItem key={sourceKey(option)} value={sourceKey(option)}>
                    {option.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {source?.source === "app" ? (
            <Field>
              <FieldLabel htmlFor={`${id}-event`}>Event</FieldLabel>
              <Select
                items={events.map((event) => ({
                  value: event.eventType,
                  label: event.eventName,
                }))}
                onValueChange={(next) => {
                  setEventType(next ?? "");
                  changeDraft();
                }}
                value={eventType || null}
              >
                <SelectTrigger className="w-full" id={`${id}-event`}>
                  <SelectValue placeholder="Pick an event" />
                </SelectTrigger>
                <SelectContent>
                  {events.map((event) => (
                    <SelectItem key={event.eventType} value={event.eventType}>
                      {event.eventName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {source.delivery === "polled" ? (
                <FieldDescription>
                  {source.name} is checked for new events every few minutes.
                </FieldDescription>
              ) : null}
            </Field>
          ) : source ? (
            <Field>
              <FieldLabel htmlFor={`${id}-event`}>Event (optional)</FieldLabel>
              <Input
                id={`${id}-event`}
                maxLength={128}
                onChange={(event) => {
                  setEventType(event.target.value);
                  changeDraft();
                }}
                placeholder="Any event"
                value={eventType}
              />
              <FieldDescription>
                The event's type as {source.name} names it, or the start of one.
                Left empty, any event wakes it.
              </FieldDescription>
            </Field>
          ) : null}
          {source && PASTES_SECRET.has(source.source) ? (
            <Field>
              <FieldLabel htmlFor={`${id}-secret`}>
                Signing secret (optional)
              </FieldLabel>
              <Input
                autoComplete="off"
                id={`${id}-secret`}
                maxLength={4096}
                onChange={(event) => setSecret(event.target.value)}
                type="password"
                value={secret}
              />
              <FieldDescription>
                The secret {source.name} made for this webhook. Events are
                refused until it's here.
              </FieldDescription>
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${id}-condition`}>
              Only if (optional)
            </FieldLabel>
            <Textarea
              id={`${id}-condition`}
              maxLength={CONDITION_MAX}
              onChange={(event) => {
                setCondition(event.target.value);
                changeDraft();
              }}
              placeholder="It's a customer complaint"
              value={condition}
            />
            <FieldDescription>
              In your words. Each event is checked against this before it wakes{" "}
              {agent.name}, and one that doesn't match costs nothing.
            </FieldDescription>
          </Field>
        </FieldGroup>
        {source ? (
          <p className="mt-4 text-muted-foreground text-sm" data-slot="draft">
            Wakes when: {wakeUpLine({ eventName, condition })}
          </p>
        ) : null}
        {test.data ? <TestResults result={test.data} /> : null}
        {test.error || add.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(test.error ?? add.error)}
          </p>
        ) : null}
        <p className="mt-4 text-muted-foreground text-xs">
          Up to {limits.eventsPerHour} events an hour and {limits.eventsPerDay}{" "}
          a day across all your Bots.
        </p>
      </PageCard>
    </form>
  );
}

/**
 * Which of the last few real events would have woken it, and why. Before any has reached OpenBot, they
 * are the latest items read just now from the person's own app (`readFrom`), which Test only reads.
 */
function TestResults({ result }: { result: EventWakeUpTest }) {
  if (result.events.length === 0)
    return (
      <Item
        className="mt-4"
        data-row="test-none"
        role="status"
        size="sm"
        variant="muted"
      >
        <ItemMedia variant="icon">
          <IconInfoCircle />
        </ItemMedia>
        <ItemContent>
          <ItemDescription className="line-clamp-none">
            {result.note ?? "No events of this kind have arrived yet."}
          </ItemDescription>
        </ItemContent>
      </Item>
    );
  const woke = result.events.filter((event) => event.wouldWake).length;
  const count = result.events.length;
  // The app by the one rule (shared/app-name.ts), whether the server sent its name or its key.
  const readFrom = result.readFrom ? appName(result.readFrom) : null;
  const last = readFrom
    ? `your last ${count} in ${readFrom}`
    : `the last ${count}`;
  return (
    <section
      aria-label="Test results"
      className="mt-4"
      data-read-from={readFrom ?? undefined}
    >
      <p className="text-sm">
        {woke === 0
          ? `None of ${last} would wake it.`
          : `${woke} of ${last} would wake it.`}
      </p>
      {readFrom ? (
        <p className="mt-1 text-muted-foreground text-xs">
          Read just now from your {readFrom}. Nothing there was changed.
        </p>
      ) : null}
      <PageRows>
        {result.events.map((event, index) => (
          <div key={`${event.receivedAt}-${event.summary}`}>
            {index > 0 ? <Separator /> : null}
            <Item
              data-origin={event.origin ?? "received"}
              data-row="test-event"
              data-would-wake={event.wouldWake}
              size="sm"
            >
              <ItemContent>
                <ItemTitle className="line-clamp-2">{event.summary}</ItemTitle>
                <ItemDescription>
                  {[relativeTime(event.receivedAt), event.reason]
                    .filter(Boolean)
                    .join(" · ")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Badge variant={event.wouldWake ? "secondary" : "muted"}>
                  {event.wouldWake ? "Would wake it" : "Wouldn't wake it"}
                </Badge>
              </ItemActions>
            </Item>
          </div>
        ))}
      </PageRows>
    </section>
  );
}

/**
 * Saved, for a sender that posts to an address OpenBot gives: where to send events, and for GitHub
 * and a generic webhook the signing secret, which is shown now and never again.
 */
function SendEventsHere({
  saved,
  back,
}: {
  saved: EventWakeUpResponse;
  back: { params: { agentId: string }; to: "/bots/$agentId/proactivity" };
}) {
  const { eventWakeUp, secret } = saved;
  return (
    <PageCard
      footer={
        <Button render={(props) => <Link {...back} {...props} />} size="sm">
          <IconCheck />
          Done
        </Button>
      }
    >
      <h2 className="font-medium text-sm">Send its events here</h2>
      <p className="mt-1 text-muted-foreground text-sm">
        {eventWakeUp.source === "email"
          ? "Forward or send email to this address to wake it."
          : "Paste these into its webhook settings."}
        {secret ? " The secret is shown only now." : null}
      </p>
      <FieldGroup className="mt-4">
        {eventWakeUp.address ? (
          <Field>
            <FieldLabel htmlFor="event-address">Address</FieldLabel>
            <Input id="event-address" readOnly value={eventWakeUp.address} />
          </Field>
        ) : null}
        {secret ? (
          <Field>
            <FieldLabel htmlFor="event-secret">Signing secret</FieldLabel>
            <Input id="event-secret" readOnly value={secret} />
          </Field>
        ) : null}
      </FieldGroup>
    </PageCard>
  );
}
