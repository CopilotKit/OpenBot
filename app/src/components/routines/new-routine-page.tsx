import { useSelector } from "@tanstack/react-form";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  OnChiefOfStaffSchedule,
  useReportsToChiefOfStaff,
} from "@/components/chief-of-staff/schedule";
import { ConnectorsPageLink } from "@/components/connections/connectors-page-link";
import { IconChevronRight } from "@/components/icons";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { ReadOnlyNotice } from "@/components/licence/read-only";
import {
  ScheduleWhen,
  useRoutineForm,
} from "@/components/routines/schedule-when";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { RoutineDraft } from "@/lib/api/generated/model";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSummary,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import {
  deploymentCapabilitiesQueryOptions,
  GOAL_EVENT_SOURCES_BEFORE,
  useGoalEventSources,
} from "@/lib/deployment/queries";
import { submitForm } from "@/lib/form-submit";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { useReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";
import { setGoalRules } from "@/lib/planning/goal-rules";
import {
  proactiveAllowedQueryOptions,
  proactiveSettingsQueryOptions,
} from "@/lib/proactive";
import { draftValues } from "@/lib/routines/draft";
import {
  browserTimeZone,
  DOES,
  EVENT_SOURCES,
  NEW_CONVERSATION,
  ROUTINE_FORM_DEFAULTS,
  type RoutineEventSource,
  type RoutineFormValues,
  STARTS,
} from "@/lib/routines/form";
import { CHECK_IN_INTERVALS } from "@/lib/routines/merged";
import {
  createFromPlanMutationOptions,
  SavedButRefused,
} from "@/lib/routines/mutations";
import { planRoutine, type RoutinePlan } from "@/lib/routines/plan";
import {
  brokenRules,
  type RuleField,
  type RuleMessages,
} from "@/lib/routines/rules";
import { cn } from "@/lib/utils";
import { openingOf } from "@/lib/voice/cut";
import { queryClient } from "@/query-client";

/** The conversations a routine for this Bot may post in: live ones the Bot is in. */
function conversationsWith(
  channels: ChannelSummary[] | undefined,
  agentId: string,
): ChannelSummary[] {
  return (channels ?? []).filter(
    (channel) =>
      channel.active && !channel.task && channel.agentIds.includes(agentId),
  );
}

function conversationName(channel: ChannelSummary): string {
  const title = (channel.summary || untitledLine(channel) || "").trim();
  // What the sidebar calls one nobody has named or written in yet.
  return title ? openingOf(title, 60) : "New conversation";
}

/** The id of a field's message, which its control names in `aria-describedby`. */
const errorId = (name: RuleField) => `${name}-error`;

function sameMessages(a: RuleMessages, b: RuleMessages): boolean {
  const names = Object.keys(a) as RuleField[];
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => a[name] === b[name])
  );
}

type Does = (typeof DOES)[number];

const DOES_LABEL: Record<Does, string> = {
  act: "Act for you",
  tell: "Only tell you",
};

const INTERVAL_LABEL = Object.fromEntries(
  CHECK_IN_INTERVALS.map(({ minutes, label }) => [String(minutes), label]),
) as Record<string, string>;

type Starts = (typeof STARTS)[number];

const STARTS_LABEL: Record<Starts, string> = {
  schedule: "On a schedule",
  event: "When something happens",
  now: "Now, once",
};

const EVENT_SOURCE_LABEL: Record<RoutineEventSource, string> = {
  github: "GitHub",
  slack: "Slack",
  connector: "Connector",
};

/** The Routines list a page came from: one Bot's, or every Bot's. */
export function routinesOf(agentId: string | undefined) {
  return agentId
    ? linkOptions({ to: "/bots/$agentId/routines", params: { agentId } })
    : linkOptions({ to: "/routines" });
}

/**
 * A routine form drawn in a dialog, over the new design's plan panel, in place of its own page. The
 * fields are the page's own; only what is around them, and where the person goes after, differ.
 */
export type RoutineDialogPlace = {
  /** Cancel: close the dialog. */
  onCancel: () => void;
  /**
   * The work was saved (or, after a partial save, Go to Routines was pressed): close the dialog and
   * show where it went. `kind` is what was made, for the Bot it was made for.
   */
  onDone: (made: { agentId: string; kind: RoutinePlan["kind"] }) => void;
};

/** What a plan made, and for which Bot. */
function madeBy(plan: RoutinePlan): {
  agentId: string;
  kind: RoutinePlan["kind"];
} {
  return {
    agentId:
      plan.kind === "goal"
        ? plan.goal.botId
        : plan.kind === "routine"
          ? plan.routine.botId
          : plan.checkIn.botId,
    kind: plan.kind,
  };
}

/**
 * New routine, on a screen of its own: a Bot, what it does, when, and where it posts.
 *
 * The shape other assistants use for scheduled work. A frequency picker with a time, read back as
 * a sentence, and a way out for anything the picker does not cover: ask the Bot, which writes any
 * schedule through the same store this page does. `agentId` and `channelId` arrive pre-filled from
 * a Bot's Routines page and from the clock beside a conversation's message box. A `draft` is the
 * Routines box's reading of a sentence, which fills in the rest.
 *
 * With `dialog`, the same form is drawn in a dialog (the new design's plan panel opens it there).
 */
export function NewRoutinePage({
  agentId: presetAgentId,
  channelId: presetChannelId,
  draft,
  dialog,
  goal = false,
}: {
  agentId?: string;
  channelId?: string;
  /** What the Routines box read from a sentence: it opens the form already filled in. */
  draft?: RoutineDraft;
  /** Drawn in a dialog rather than on its own page. */
  dialog?: RoutineDialogPlace;
  /** Opened as Set a goal: Advanced settings, where Done when is, open from the start. */
  goal?: boolean;
}) {
  const navigate = useNavigate();
  // Cancel and the back link go to the Routines list it came from: the Bot's own, or every Bot's in
  // Settings.
  const back = routinesOf(presetAgentId);
  // After a save: from a Bot's page, the chosen Bot's list (it may differ from the preset); from
  // Settings, which lists every Bot's routines, back to Settings whichever Bot was picked.
  const after = (agentId: string) =>
    routinesOf(presetAgentId ? agentId || presetAgentId : undefined);
  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const words = useCoordinatorWords();
  const createFromPlan = useMutation(
    createFromPlanMutationOptions(queryClient, words),
  );
  // Only tell you is offered once the answer says an admin allows check-ins: not while it loads.
  const allowed = useQuery(proactiveAllowedQueryOptions()).data === true;
  // The same request as `allowed`: both read one key.
  const checkIns = useQuery(proactiveSettingsQueryOptions());
  /*
   * Only a source the server matches to a goal's subscriptions (`goalEventSources`): one it doesn't
   * would be saved and never start the goal. Every other source starts a goal through a trigger,
   * added on the goal's page.
   *
   * FOUND IN REVIEW: Slack was offered in the personal edition, which has no Slack. FOUND 9 DECEMBER
   * 2026: Slack and Connected app were offered everywhere, and neither had ever started a goal:
   * Slack's events reach a goal only through a Slack trigger, and nothing sends a connected app's.
   */
  const matched = useGoalEventSources() ?? GOAL_EVENT_SOURCES_BEFORE;
  const eventSources = EVENT_SOURCES.filter((source) =>
    matched.includes(source),
  );
  // The personal edition has no Slack, so the sources a trigger brings don't name it there.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const triggerSources = personal
    ? "Linear, Sentry, PagerDuty, email and webhooks"
    : "Slack, Linear, Sentry, PagerDuty, email and webhooks";
  const timeZone = browserTimeZone();
  // A check-in for a Bot that reports to the Chief of Staff looks on its schedule, not its own.
  const reportsToChiefOfStaff = useReportsToChiefOfStaff();
  // A write was saved, or its answer was lost. Lock the form to prevent duplicate work.
  const saved = createFromPlan.error instanceof SavedButRefused;
  const plan = createFromPlan.variables;
  const savedFor = plan ? madeBy(plan).agentId : "";

  const defaultValues: RoutineFormValues = draft
    ? draftValues(draft, presetAgentId ?? "")
    : {
        ...ROUTINE_FORM_DEFAULTS,
        agentId: presetAgentId ?? "",
        channelId:
          presetChannelId && presetAgentId ? presetChannelId : NEW_CONVERSATION,
      };

  const readOnly = useReadOnly();

  // Whether this page is still open, read after the create's requests come back.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  /*
   * The rules the answers break now. Set a goal, in the new design's dialog, also needs Done when, as
   * the design's does (`setGoalRules`); this page's own form, the API and the Bot tools don't.
   */
  const rules = (values: RoutineFormValues): RuleMessages => {
    const messages = brokenRules(values, allowed, checkIns.data);
    const needed = goal && dialog ? setGoalRules(values).doneWhen : undefined;
    if (needed) messages.doneWhen ??= needed;
    return messages;
  };

  const form = useRoutineForm(defaultValues, async (value) => {
    if (saved) return;
    // Answers that break a rule write nothing. Pressing Create shows every message (`shown`).
    if (Object.keys(rules(value)).length > 0) return;
    // A tell with check-ins off is held by the rule on It should, so this is what was chosen.
    const made = planRoutine(value, timeZone, undefined, {
      onChiefOfStaffSchedule: reportsToChiefOfStaff(value.agentId),
    });
    try {
      await createFromPlan.mutateAsync(made);
    } catch {
      // The alert under the form says what happened, from `createFromPlan.error`.
      return;
    }
    // The person may have left, by the sidebar, while this ran; then there is nowhere to send them.
    // A tell is a proactive check, listed on its Bot's Proactivity tab, not among the routines.
    if (!open.current) return;
    if (dialog) dialog.onDone(madeBy(made));
    else
      await navigate(
        value.does === "tell" && value.agentId
          ? {
              to: "/bots/$agentId/proactivity",
              params: { agentId: value.agentId },
            }
          : after(value.agentId),
      );
  });

  /**
   * The messages the page shows: the rules the answers break now (`brokenRules`), each on a field the
   * person worked on, or on every field once they pressed Create. It should's needs neither: an
   * admin made it wrong, not the person.
   *
   * Worked out from the answers each time rather than kept by field validators. A validator's result
   * sits in the slot of the event that ran it (mount, change, submit), and each event clears only
   * some slots, so the message showing was whichever event ran last: asking a field again to follow
   * an answer it reads wiped its submit message while its rule still failed, and marked it touched.
   * Here a message is there exactly while its rule fails, and only the person's own edits and Create
   * count as working on a field. Nothing is asked again when an answer, or `allowed`, changes.
   */
  const shown = useSelector(
    form.store,
    (state) => {
      const pressed = state.submissionAttempts > 0;
      const messages: RuleMessages = {};
      for (const [name, message] of Object.entries(rules(state.values)) as [
        RuleField,
        string,
      ][])
        if (name === "does" || pressed || state.fieldMeta[name]?.isTouched)
          messages[name] = message;
      return messages;
    },
    { compare: sameMessages },
  );

  /*
   * Where focus goes. Each press of Create with a message showing moves it to the first field that
   * has one, in the order the page draws them; a message that comes or goes while the person types
   * moves nothing. After a partial or uncertain save, Create (which had focus) is replaced by Go to
   * Routines, so focus moves there instead of falling back to the page.
   */
  const formRef = useRef<HTMLFormElement>(null);
  const goToRoutines = useRef<HTMLElement | null>(null);
  const attempts = useSelector(form.store, (state) => state.submissionAttempts);
  const focusedFor = useRef(0);
  useEffect(() => {
    if (attempts === focusedFor.current) return;
    focusedFor.current = attempts;
    formRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }, [attempts]);
  useEffect(() => {
    if (saved) goToRoutines.current?.focus();
  }, [saved]);

  /*
   * Advanced settings: open from the start when what fills the form already set one of them (a
   * sentence that named it, or the clock beside a conversation), and held open while one of them has
   * a message, so Create can move focus to it.
   */
  const [advanced, setAdvanced] = useState(
    Boolean(
      goal ||
        defaultValues.doneWhen ||
        defaultValues.title ||
        defaultValues.channelId !== NEW_CONVERSATION,
    ),
  );
  const advancedOpen =
    advanced || "doneWhen" in shown || "title" in shown || "channelId" in shown;

  const botItems = Object.fromEntries(
    (agents.data ?? []).map((agent) => [agent.id, agent.name]),
  ) as Record<string, string>;

  const startsSelect = (
    <form.Field name="starts">
      {(field) => (
        <Select
          disabled={saved}
          items={STARTS_LABEL}
          onValueChange={(value) => field.handleChange(value as Starts)}
          value={field.state.value}
        >
          <SelectTrigger
            aria-label="Starts"
            className="min-w-44 flex-1"
            id={field.name}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {STARTS.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {STARTS_LABEL[choice]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
    </form.Field>
  );

  const buttons = saved ? (
    // Cancel says nothing was kept. After a partial or uncertain save the work is kept, and Go to
    // Routines goes to the same list.
    dialog && plan ? (
      <Button
        onClick={() => dialog.onDone(madeBy(plan))}
        ref={(element: HTMLElement | null) => {
          goToRoutines.current = element;
        }}
        type="button"
        variant="outline"
      >
        Go to Routines
      </Button>
    ) : (
      <Button
        // A link drawn as a button, so the ref is any element.
        ref={(element: HTMLElement | null) => {
          goToRoutines.current = element;
        }}
        render={(props) => (
          <Link
            {...props}
            // The Bot the work was saved for, not the one the picker shows.
            {...after(savedFor)}
          />
        )}
        variant="outline"
      >
        Go to Routines
      </Button>
    )
  ) : (
    <>
      {createFromPlan.isPending ? (
        // Not a link while the writes are on their way: leaving now would hide what they answer.
        <Button disabled variant="outline">
          Cancel
        </Button>
      ) : dialog ? (
        <Button onClick={dialog.onCancel} type="button" variant="outline">
          Cancel
        </Button>
      ) : (
        <Button
          render={(props) => <Link {...props} {...back} />}
          variant="outline"
        >
          Cancel
        </Button>
      )}
      {/* Enabled while a message shows: pressing it takes the person to the first one. A
          disabled button says nothing about why, and a keyboard can't reach it. */}
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(isSubmitting) => (
          <Button
            disabled={isSubmitting || createFromPlan.isPending}
            type="submit"
          >
            {isSubmitting || createFromPlan.isPending
              ? "Creating…"
              : dialog
                ? "Create"
                : "Create routine"}
          </Button>
        )}
      </form.Subscribe>
    </>
  );

  const readOnlyNotice = (
    <ReadOnlyNotice what="You can't make a routine right now." />
  );
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitForm(form);
  };

  if (dialog)
    return (
      <>
        <DialogHeader>
          <DialogTitle>New routine</DialogTitle>
        </DialogHeader>
        {/* Read-only for want of a payment: the server would refuse the routine. */}
        {readOnly ? (
          <DialogBody>{readOnlyNotice}</DialogBody>
        ) : (
          <form
            className="routine-dialog-form"
            noValidate
            onSubmit={onSubmit}
            ref={formRef}
          >
            <DialogBody>{fields()}</DialogBody>
            <DialogFooter>{buttons}</DialogFooter>
          </form>
        )}
      </>
    );

  // Read-only for want of a payment: the server would refuse the routine, so nobody fills it in.
  if (readOnly)
    return (
      <PageShell
        backButton={{ label: "Routines", linkProps: back }}
        title="New routine"
      >
        {readOnlyNotice}
      </PageShell>
    );

  return (
    <PageShell
      // Not a link while the writes are on their way, as Cancel isn't: leaving would hide their answer.
      backButton={{
        label: "Routines",
        linkProps: back,
        disabled: createFromPlan.isPending,
      }}
      description="Pick a Bot, say what it does, and choose when it starts."
      title="New routine"
    >
      <form noValidate ref={formRef} onSubmit={onSubmit}>
        {/*
         * One card, labels straight above their fields, so the whole form and its Create button fit
         * a laptop window: who and how, what to do, when, as one line of compact controls. What most
         * routines leave alone (when it's done, where it posts, its name) is behind Advanced settings.
         */}
        <PageCard footer={buttons}>{fields()}</PageCard>
      </form>
    </PageShell>
  );

  /** The fields, the same on the page and in the dialog. */
  function fields() {
    return (
      <FieldGroup>
        <form.Subscribe selector={(state) => state.values.does}>
          {(does) => {
            // Not drawn without check-ins: a picker with only Act for you asks nothing. Still
            // drawn for an Only tell you picked before an admin turned them off, to say so.
            const asksDoes = allowed || does === "tell";
            return (
              <div
                className={cn(
                  "grid gap-5",
                  asksDoes && "sm:grid-cols-2 sm:gap-4",
                )}
              >
                <form.Field name="agentId">
                  {(field) => {
                    const isInvalid = field.name in shown;
                    return (
                      <Field data-invalid={isInvalid}>
                        <FieldLabel htmlFor={field.name}>Bot</FieldLabel>
                        <Select
                          disabled={saved}
                          items={botItems}
                          onValueChange={(value) => {
                            const next = String(value ?? "");
                            field.handleChange(next);
                            // Another Bot is in other conversations: start a new one unless this one is shared.
                            const current = form.getFieldValue("channelId");
                            if (
                              !conversationsWith(channels.data, next).some(
                                (channel) => channel.id === current,
                              )
                            ) {
                              form.setFieldValue("channelId", NEW_CONVERSATION);
                            }
                          }}
                          value={field.state.value || null}
                        >
                          <SelectTrigger
                            aria-invalid={isInvalid}
                            aria-describedby={
                              isInvalid ? errorId(field.name) : undefined
                            }
                            className="w-full"
                            id={field.name}
                          >
                            <SelectValue placeholder="Choose a Bot" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {(agents.data ?? []).map((agent) => (
                                <SelectItem key={agent.id} value={agent.id}>
                                  {/* Hidden: the name beside it already says who. */}
                                  <span aria-hidden="true" className="contents">
                                    <AbstractAvatar
                                      finish={agent.finish}
                                      name={agent.name}
                                      seed={agent.avatarSeed}
                                      size={18}
                                    />
                                  </span>
                                  {agent.name}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                        {isInvalid ? (
                          <FieldError id={errorId(field.name)}>
                            {shown[field.name]}
                          </FieldError>
                        ) : null}
                      </Field>
                    );
                  }}
                </form.Field>

                {asksDoes ? (
                  <form.Field name="does">
                    {(field) => {
                      // Shown without a touch: the person didn't change it, an admin did.
                      const isInvalid = field.name in shown;
                      return (
                        <Field data-invalid={isInvalid}>
                          <FieldLabel htmlFor={field.name}>
                            It should
                          </FieldLabel>
                          <Select
                            disabled={saved}
                            items={DOES_LABEL}
                            onValueChange={(value) =>
                              field.handleChange(value as Does)
                            }
                            value={field.state.value}
                          >
                            <SelectTrigger
                              aria-invalid={isInvalid}
                              aria-describedby={
                                isInvalid ? errorId(field.name) : undefined
                              }
                              className="w-full"
                              id={field.name}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                {/* Once check-ins are off, Only tell you can't be chosen. It stays
                                        listed: the Select resets a value whose item goes away, which
                                        would switch it to Act for you without asking. */}
                                {DOES.map((choice) => (
                                  <SelectItem
                                    disabled={choice === "tell" && !allowed}
                                    key={choice}
                                    value={choice}
                                  >
                                    {DOES_LABEL[choice]}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                          {field.state.value === "tell" ? (
                            <FieldDescription>
                              It reads and raises what needs you. It changes
                              nothing.
                            </FieldDescription>
                          ) : null}
                          {isInvalid ? (
                            <FieldError id={errorId(field.name)}>
                              {shown[field.name]}
                            </FieldError>
                          ) : null}
                        </Field>
                      );
                    }}
                  </form.Field>
                ) : null}
              </div>
            );
          }}
        </form.Subscribe>

        <form.Field name="instruction">
          {(field) => {
            const isInvalid = field.name in shown;
            return (
              <Field data-invalid={isInvalid}>
                <FieldLabel htmlFor={field.name}>What to do</FieldLabel>
                <Textarea
                  disabled={saved}
                  aria-invalid={isInvalid}
                  aria-describedby={isInvalid ? errorId(field.name) : undefined}
                  id={field.name}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="Send me a summary of yesterday's new leads"
                  rows={3}
                  value={field.state.value}
                />
                {isInvalid ? (
                  <FieldError id={errorId(field.name)}>
                    {shown[field.name]}
                  </FieldError>
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        {/* When, as one line: Starts, then what that start needs. Only tell you has no start of
                its own, only how often it looks. */}
        <form.Subscribe
          selector={(state) => [
            state.values.does,
            state.values.starts,
            state.values.eventSource,
            state.values.agentId,
          ]}
        >
          {([does, starts, eventSource, agentId]) =>
            does === "tell" && reportsToChiefOfStaff(agentId ?? "") ? (
              // Its Bot reports to the Chief of Staff, so it looks on that schedule: a how
              // often of its own would do nothing, and none is sent.
              <Field>
                <FieldLabel>How often</FieldLabel>
                <OnChiefOfStaffSchedule />
              </Field>
            ) : does === "tell" ? (
              <form.Field name="interval">
                {(field) => (
                  <Field>
                    <FieldLabel htmlFor={field.name}>How often</FieldLabel>
                    <Select
                      disabled={saved}
                      items={INTERVAL_LABEL}
                      onValueChange={(value) =>
                        field.handleChange(String(value))
                      }
                      value={field.state.value}
                    >
                      <SelectTrigger className="w-full sm:w-64" id={field.name}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {CHECK_IN_INTERVALS.map(({ minutes, label }) => (
                            <SelectItem key={minutes} value={String(minutes)}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </form.Field>
            ) : starts === "schedule" ? (
              // The time is the browser's own, so its zone goes unsaid: it is the reader's.
              <ScheduleWhen
                disabled={saved}
                form={form}
                lead={startsSelect}
                timeError={shown.time}
              />
            ) : (
              <Field data-invalid={"eventType" in shown}>
                <FieldLabel htmlFor="starts">When</FieldLabel>
                <div className="flex flex-wrap gap-3">
                  {startsSelect}
                  {starts === "event" ? (
                    <>
                      <form.Field name="eventSource">
                        {(field) => (
                          <Select
                            disabled={saved}
                            items={EVENT_SOURCE_LABEL}
                            onValueChange={(value) =>
                              field.handleChange(value as RoutineEventSource)
                            }
                            value={field.state.value}
                          >
                            <SelectTrigger
                              aria-label="Source"
                              className="min-w-36 flex-1"
                              id={field.name}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                {eventSources.map((source) => (
                                  <SelectItem key={source} value={source}>
                                    {EVENT_SOURCE_LABEL[source]}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        )}
                      </form.Field>
                      <form.Field name="eventType">
                        {(field) => {
                          const isInvalid = field.name in shown;
                          return (
                            <Input
                              aria-describedby={
                                isInvalid ? errorId(field.name) : undefined
                              }
                              aria-invalid={isInvalid}
                              aria-label="Event"
                              className="min-w-40 flex-1"
                              disabled={saved}
                              id={field.name}
                              name={field.name}
                              onBlur={field.handleBlur}
                              onChange={(event) =>
                                field.handleChange(event.target.value)
                              }
                              placeholder={
                                eventSource === "github"
                                  ? "issues.opened"
                                  : "Event"
                              }
                              value={field.state.value}
                            />
                          );
                        }}
                      </form.Field>
                    </>
                  ) : null}
                </div>
                {starts === "event" && eventSource === "github" ? (
                  <FieldDescription>
                    Events come from the repositories you connected on{" "}
                    <ConnectorsPageLink />.
                  </FieldDescription>
                ) : null}
                {starts === "event" ? (
                  <FieldDescription>
                    {triggerSources} start a goal through a trigger. Add one on
                    the goal's page once it's made.
                  </FieldDescription>
                ) : null}
                {starts === "event" && "eventType" in shown ? (
                  <FieldError id={errorId("eventType")}>
                    {shown.eventType}
                  </FieldError>
                ) : null}
              </Field>
            )
          }
        </form.Subscribe>

        <Collapsible onOpenChange={setAdvanced} open={advancedOpen}>
          <CollapsibleTrigger
            render={
              <Button
                className="group/advanced"
                size="sm"
                type="button"
                variant="ghost"
              />
            }
          >
            <IconChevronRight className="transition-transform group-data-[panel-open]/advanced:rotate-90 motion-reduce:transition-none" />
            Advanced settings
          </CollapsibleTrigger>
          <CollapsibleContent>
            <FieldGroup className="mt-4">
              {/* Only tell you is never done: it looks until you stop it. */}
              <form.Subscribe
                selector={(state) => [state.values.does, state.values.starts]}
              >
                {([does, starts]) =>
                  does === "tell" ? null : (
                    <form.Field name="doneWhen">
                      {(field) => {
                        const isInvalid = field.name in shown;
                        // Set a goal in the new design asks for it on a schedule (`setGoalRules`).
                        const needed =
                          goal && dialog !== undefined && starts === "schedule";
                        return (
                          <Field data-invalid={isInvalid}>
                            <FieldLabel htmlFor={field.name}>
                              {needed ? "Done when" : "Done when (optional)"}
                            </FieldLabel>
                            <Textarea
                              disabled={saved}
                              aria-invalid={isInvalid}
                              aria-required={needed ? true : undefined}
                              aria-describedby={
                                isInvalid ? errorId(field.name) : undefined
                              }
                              id={field.name}
                              name={field.name}
                              onBlur={field.handleBlur}
                              onChange={(event) =>
                                field.handleChange(event.target.value)
                              }
                              placeholder={
                                needed
                                  ? "The original target is met."
                                  : starts === "now"
                                    ? "Empty: done when the work is"
                                    : "Empty: it keeps going until you stop it"
                              }
                              rows={2}
                              value={field.state.value}
                            />
                            {isInvalid ? (
                              <FieldError id={errorId(field.name)}>
                                {shown[field.name]}
                              </FieldError>
                            ) : null}
                          </Field>
                        );
                      }}
                    </form.Field>
                  )
                }
              </form.Subscribe>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 sm:gap-4">
                <form.Subscribe selector={(state) => state.values.agentId}>
                  {(agentId) => {
                    const shared = conversationsWith(channels.data, agentId);
                    // The conversation the clock was pressed in, second and called what it is
                    // to the person who just left it, even when it is past the roster's first
                    // page. The server still checks the Bot is in it.
                    const here =
                      presetChannelId && agentId === presetAgentId
                        ? { [presetChannelId]: "This conversation" }
                        : {};
                    const items: Record<string, string> = {
                      [NEW_CONVERSATION]: "A new conversation",
                      ...here,
                      ...Object.fromEntries(
                        shared.map((channel) => [
                          channel.id,
                          conversationName(channel),
                        ]),
                      ),
                      ...here,
                    };
                    const choices = Object.entries(items);
                    return (
                      <form.Field name="channelId">
                        {(field) => (
                          <Field>
                            <FieldLabel htmlFor={field.name}>
                              Posts in
                            </FieldLabel>
                            <Select
                              disabled={saved || !agentId}
                              items={items}
                              onValueChange={(value) =>
                                field.handleChange(String(value))
                              }
                              value={
                                field.state.value in items
                                  ? field.state.value
                                  : NEW_CONVERSATION
                              }
                            >
                              <SelectTrigger className="w-full" id={field.name}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectGroup>
                                  {choices.map(([value, label]) => (
                                    <SelectItem key={value} value={value}>
                                      {label}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          </Field>
                        )}
                      </form.Field>
                    );
                  }}
                </form.Subscribe>

                <form.Field name="title">
                  {(field) => {
                    const isInvalid = field.name in shown;
                    return (
                      <Field data-invalid={isInvalid}>
                        <FieldLabel htmlFor={field.name}>Name</FieldLabel>
                        <Input
                          disabled={saved}
                          aria-invalid={isInvalid}
                          aria-describedby={
                            isInvalid ? errorId(field.name) : undefined
                          }
                          id={field.name}
                          name={field.name}
                          onBlur={field.handleBlur}
                          onChange={(event) =>
                            field.handleChange(event.target.value)
                          }
                          placeholder="Morning leads"
                          value={field.state.value}
                        />
                        {isInvalid ? (
                          <FieldError id={errorId(field.name)}>
                            {shown[field.name]}
                          </FieldError>
                        ) : null}
                      </Field>
                    );
                  }}
                </form.Field>
              </div>
            </FieldGroup>
          </CollapsibleContent>
        </Collapsible>

        {createFromPlan.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(createFromPlan.error)}
          </p>
        ) : null}
      </FieldGroup>
    );
  }
}
