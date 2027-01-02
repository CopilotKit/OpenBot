import { useMutation } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
import {
  IconBellRinging,
  IconBrandGithub,
  IconBrandSlack,
  IconBug,
  IconListCheck,
  IconMail,
  IconPlus,
  IconWebhook,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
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
  ItemFooter,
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
import { Switch } from "@/components/ui/switch";
import { useFeatureGate } from "@/lib/feature-gates/use-feature-gate";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";
import { addressForOutside, usePublicAppAddress } from "@/lib/public-address";
import {
  createTriggerMutationOptions,
  type ResponsibilityRecord,
  removeTriggerMutationOptions,
  revealTriggerSecretMutationOptions,
  setTriggerEnabledMutationOptions,
  setTriggerSecretMutationOptions,
  type TriggerConfig,
  type TriggerKind,
  type TriggerRecord,
} from "@/lib/responsibilities";
import { queryClient } from "@/query-client";
import { useGoalTriggers } from "./use-goal-reads";

export const KIND_LABEL: Record<TriggerKind, string> = {
  webhook: "Webhook",
  github: "GitHub",
  linear: "Linear",
  sentry: "Sentry",
  pagerduty: "PagerDuty",
  email: "Email",
  slack: "Slack",
};
export const KIND_ICON: Record<TriggerKind, typeof IconWebhook> = {
  webhook: IconWebhook,
  github: IconBrandGithub,
  linear: IconListCheck,
  sentry: IconBug,
  pagerduty: IconBellRinging,
  email: IconMail,
  slack: IconBrandSlack,
};
export const KIND_HELP: Record<TriggerKind, string> = {
  webhook:
    "POST JSON to this URL with the Authorization header, or with Standard Webhooks signature headers. A 200 means it was received, not that the run finished.",
  github:
    "In the repository's Settings → Webhooks, set the payload URL to this URL, content type application/json, and the secret to the key.",
  linear:
    "In Linear, Settings → API → Webhooks: set the URL, then paste the signing secret Linear shows here.",
  sentry:
    "In a Sentry internal integration, set the webhook URL, then paste the integration's client secret here.",
  pagerduty:
    "In PagerDuty, Integrations → Generic Webhooks (v3): set the URL, then paste the secret shown on creation here.",
  email: "Send or forward mail to this address to start a run.",
  slack:
    "Starts on Slack events this Bot receives. Messages sent before you added the trigger are ignored.",
};
export const VENDOR_SECRET: ReadonlySet<TriggerKind> = new Set([
  "linear",
  "sentry",
  "pagerduty",
]);
export const SLACK_MODE = {
  mention: "The Bot is mentioned",
  phrase: "A message contains a phrase",
  reaction: "A reaction is added",
  message: "Any message",
} as const;
export type SlackMode = keyof typeof SLACK_MODE;
const list = (value: string) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** What a person types into a trigger's form, each list as one comma-separated line. */
export type TriggerFields = {
  kind: TriggerKind;
  eventTypes: string;
  fieldPath: string;
  fieldEquals: string;
  repository: string;
  senders: string;
  teamId: string;
  mode: SlackMode;
  phrases: string;
  reactions: string;
  channels: string;
};

export const EMPTY_TRIGGER_FIELDS: TriggerFields = {
  kind: "webhook",
  eventTypes: "",
  fieldPath: "",
  fieldEquals: "",
  repository: "",
  senders: "",
  teamId: "",
  mode: "mention",
  phrases: "",
  reactions: "",
  channels: "",
};

/**
 * A trigger's configuration from its form: Slack is a workspace, a mode and channels; every other
 * kind is an event filter, plus a repository for GitHub and senders for email. One rule for the goal
 * page's Add trigger and the plan panel's Add and Edit trigger.
 */
export function triggerConfigOf(fields: TriggerFields): TriggerConfig {
  const { kind } = fields;
  if (kind === "slack")
    return {
      kind,
      teamId: fields.teamId.trim(),
      mode: fields.mode,
      phrases: list(fields.phrases),
      reactions: list(fields.reactions).map((reaction) =>
        reaction.replace(/:/g, ""),
      ),
      channels: list(fields.channels),
    };
  const filter = {
    eventTypes: list(fields.eventTypes),
    ...(fields.fieldPath.trim() && fields.fieldEquals.trim()
      ? {
          field: {
            path: fields.fieldPath.trim(),
            equals: fields.fieldEquals.trim(),
          },
        }
      : {}),
  };
  if (kind === "github")
    return {
      kind,
      filter,
      ...(fields.repository.trim()
        ? { repository: fields.repository.trim() }
        : {}),
    };
  if (kind === "email")
    return { kind, filter, allowedSenders: list(fields.senders) };
  return { kind, filter };
}

/** A saved trigger's configuration, back in its form's fields, for Edit trigger. */
export function triggerFieldsOf(config: TriggerConfig): TriggerFields {
  if (config.kind === "slack")
    return {
      ...EMPTY_TRIGGER_FIELDS,
      kind: "slack",
      teamId: config.teamId,
      mode: config.mode as SlackMode,
      phrases: (config.phrases ?? []).join(", "),
      reactions: (config.reactions ?? []).join(", "),
      channels: (config.channels ?? []).join(", "),
    };
  return {
    ...EMPTY_TRIGGER_FIELDS,
    kind: config.kind,
    eventTypes: (config.filter?.eventTypes ?? []).join(", "),
    fieldPath: config.filter?.field?.path ?? "",
    fieldEquals: config.filter?.field?.equals ?? "",
    repository: config.kind === "github" ? (config.repository ?? "") : "",
    senders:
      config.kind === "email" ? (config.allowedSenders ?? []).join(", ") : "",
  };
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      type="button"
      variant="outline"
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : label}
    </Button>
  );
}

/** A value somebody copies into another product: a URL, an address, a key. */
function Copyable({ children }: { children: string }) {
  return (
    <code className="break-all rounded bg-muted px-2 py-1 text-xs">
      {children}
    </code>
  );
}

export function describeFilter(config: TriggerConfig) {
  if (config.kind === "slack") {
    const channels = config.channels ?? [];
    const reactions = config.reactions ?? [];
    const where = channels.length
      ? `in ${channels.join(", ")}`
      : "in every channel the Bot is in";
    const what =
      config.mode === "mention"
        ? "when the Bot is mentioned"
        : config.mode === "message"
          ? "on any message"
          : config.mode === "phrase"
            ? `on messages containing ${(config.phrases ?? []).map((phrase) => `"${phrase}"`).join(" or ")}`
            : `on reactions${reactions.length ? ` :${reactions.join(": :")}:` : ""}`;
    return `${what} ${where} (workspace ${config.teamId})`;
  }
  const eventTypes = config.filter?.eventTypes ?? [];
  const field = config.filter?.field;
  const parts = [
    eventTypes.length ? `events ${eventTypes.join(", ")}` : "every event",
  ];
  if (field) parts.push(`where ${field.path} = ${field.equals}`);
  if (config.kind === "github" && config.repository)
    parts.push(`from ${config.repository}`);
  if (config.kind === "email" && config.allowedSenders?.length)
    parts.push(`from ${config.allowedSenders.join(", ")} (authenticated)`);
  return parts.join(" ");
}

/**
 * What starts a responsibility from outside: one row per trigger on the goal's page, and a dialog to
 * add one. A fresh key is held here, keyed by trigger, so it survives
 * the list refetching after the write that produced it.
 */
/**
 * Why a goal's triggers won't start it, while it is paused or completed, or OpenBot is read-only.
 * Nothing for a state a newer server sends that this app doesn't know.
 */
export function triggersNote(status: string, readOnly = false): string | null {
  if (status === "paused" || status === "completed")
    return `This goal is ${status}. Its triggers won't start it.`;
  return status === "active" && readOnly
    ? "Its triggers won't start it while OpenBot is read-only."
    : null;
}

export function Triggers({ goal }: { goal: ResponsibilityRecord }) {
  const triggers = useGoalTriggers(goal.id);
  const [adding, setAdding] = useState(false);
  const readOnly = useReadOnly();
  const note = triggersNote(goal.status, readOnly);
  const [freshSecret, setFreshSecret] = useState<{
    id: string;
    secret: string;
  } | null>(null);
  return (
    <PageSection
      action={
        <Button
          size="sm"
          variant="outline"
          type="button"
          onClick={() => setAdding(true)}
        >
          <IconPlus />
          Add trigger
        </Button>
      }
      title="Triggers"
    >
      {note && <p className="mt-1 text-muted-foreground text-sm">{note}</p>}
      {triggers.error && (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(triggers.error)}
        </p>
      )}
      {triggers.data?.length === 0 && (
        <p className="mt-4 text-muted-foreground text-sm">
          {readOnly
            ? "No triggers."
            : "No triggers. It runs when you press Run now, or on its schedules and events."}
        </p>
      )}
      {triggers.data?.length ? (
        <PageRows>
          {triggers.data.map((trigger, index) => (
            <Fragment key={trigger.id}>
              {index > 0 ? <Separator /> : null}
              <TriggerRow
                trigger={trigger}
                freshSecret={
                  freshSecret?.id === trigger.id ? freshSecret.secret : null
                }
                onChanged={(secret) => {
                  if (secret) setFreshSecret({ id: trigger.id, secret });
                }}
              />
            </Fragment>
          ))}
        </PageRows>
      ) : null}
      {adding ? (
        <NewTriggerDialog
          goalId={goal.id}
          botId={goal.botId}
          onClose={() => setAdding(false)}
          onCreated={(created) => {
            setAdding(false);
            if (created.secret)
              setFreshSecret({
                id: created.trigger.id,
                secret: created.secret,
              });
          }}
        />
      ) : null}
    </PageSection>
  );
}

/**
 * One trigger. On or off is binary and immediate, so it is a Switch; what it takes to wire the
 * trigger up — its URL, its key, the vendor's signing secret — sits in the footer beneath, where it
 * has the row's whole width.
 */
function TriggerRow({
  trigger,
  freshSecret,
  onChanged,
}: {
  trigger: TriggerRecord;
  freshSecret: string | null;
  /** A write that produced a new key; the triggers list itself refetches from the write. */
  onChanged: (secret: string | null) => void;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const remove = useMutation(removeTriggerMutationOptions(queryClient));
  const toggle = useMutation(setTriggerEnabledMutationOptions(queryClient));
  const Icon = KIND_ICON[trigger.kind];
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{KIND_LABEL[trigger.kind]}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {describeFilter(trigger.config)}
          {trigger.enabled ? "" : " · Paused"}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {confirmRemove ? (
          <>
            <Button
              size="sm"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate(trigger)}
            >
              Remove for good
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmRemove(false)}
            >
              Keep
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmRemove(true)}
            >
              Remove
            </Button>
            <Switch
              aria-label={`Run on this ${KIND_LABEL[trigger.kind]} trigger`}
              checked={trigger.enabled}
              disabled={toggle.isPending}
              onCheckedChange={(enabled) => {
                // Turning it off is always open; on, it would start work that can't run.
                if (enabled && stopIfReadOnly()) return;
                toggle.mutate({ trigger, enabled });
              }}
            />
          </>
        )}
      </ItemActions>
      <ItemFooter className="flex-col items-stretch">
        <TriggerSetup
          freshSecret={freshSecret}
          onChanged={onChanged}
          trigger={trigger}
        />
        {(remove.error || toggle.error) && (
          <p role="alert" className="text-destructive text-xs">
            {failureSaid(remove.error ?? toggle.error)}
          </p>
        )}
      </ItemFooter>
    </Item>
  );
}

/**
 * What it takes to wire a trigger up: how to, its URL or address to copy, its key (shown, copied,
 * copied as a header, replaced), and the vendor's signing secret pasted or replaced. One part, drawn
 * under the trigger's row on the goal's page and in its options sheet in the plan panel.
 */
export function TriggerSetup({
  trigger,
  freshSecret,
  onChanged,
}: {
  trigger: TriggerRecord;
  freshSecret: string | null;
  /** A write that produced a new key; the triggers list itself refetches from the write. */
  onChanged: (secret: string | null) => void;
}) {
  const [secret, setSecret] = useState<string | null>(freshSecret);
  const [pasted, setPasted] = useState("");
  const shown = freshSecret ?? secret;
  const reveal = useMutation(revealTriggerSecretMutationOptions());
  const rotate = useMutation(setTriggerSecretMutationOptions(queryClient));
  const publicAddress = usePublicAppAddress();
  // Why an email trigger has no address, by the one rule for a missing feature (shared/feature-gates.ts).
  const email = useFeatureGate("email", {
    before: trigger.kind !== "email" || Boolean(trigger.address),
  });
  const rotateSecret = () =>
    rotate.mutate(
      {
        trigger,
        secret: VENDOR_SECRET.has(trigger.kind) ? pasted : undefined,
      },
      {
        onSuccess: (result) => {
          setPasted("");
          setSecret(result.secret);
          onChanged(result.secret);
        },
      },
    );
  // The server's whole address for it, on the address it gives programs: a sender posting to the
  // one the app is open at can be stopped by a bot check there. A server from before `url` is
  // reached on its own web address, never OpenBot Desktop's on this computer.
  const url =
    trigger.url ??
    (trigger.path ? addressForOutside(trigger.path, publicAddress) : null);
  const generated = trigger.kind === "webhook" || trigger.kind === "github";
  return (
    <>
      {/* An email trigger with no address has none to send to: its note below says why instead. */}
      {(trigger.kind !== "email" || trigger.address) && (
        <p className="text-muted-foreground text-xs">
          {KIND_HELP[trigger.kind]}
        </p>
      )}
      {url && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">POST to</span>
          <Copyable>{url}</Copyable>
          <CopyButton value={url} label="Copy URL" />
        </div>
      )}
      {trigger.kind === "email" &&
        (trigger.address ? (
          <div className="flex flex-wrap items-center gap-2">
            <Copyable>{trigger.address}</Copyable>
            <CopyButton value={trigger.address} label="Copy address" />
          </div>
        ) : (
          <p className="text-warning text-xs">
            {!email.pending && email.notice
              ? email.notice.text
              : "Email isn't available on this OpenBot yet."}{" "}
            This trigger has no address to receive mail at.
          </p>
        ))}
      {generated && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">Key</span>
          {shown ? (
            <>
              <Copyable>{shown}</Copyable>
              <CopyButton value={shown} label="Copy key" />
              {trigger.kind === "webhook" && (
                <CopyButton
                  value={`Authorization: Bearer ${shown}`}
                  label="Copy header"
                />
              )}
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={reveal.isPending}
              onClick={() => reveal.mutate(trigger, { onSuccess: setSecret })}
            >
              Show key
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={rotate.isPending}
            onClick={rotateSecret}
          >
            Replace key
          </Button>
        </div>
      )}
      {trigger.kind === "webhook" && shown && (
        <Copyable>{`Authorization: Bearer ${shown}`}</Copyable>
      )}
      {VENDOR_SECRET.has(trigger.kind) && (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            rotateSecret();
          }}
        >
          <span
            className={trigger.hasSecret ? "text-xs" : "text-warning text-xs"}
          >
            {trigger.hasSecret
              ? "Signing secret saved"
              : "Waiting for the signing secret"}
          </span>
          <div className="flex items-center gap-2">
            <Input
              aria-label="Signing secret"
              type="password"
              autoComplete="new-password"
              placeholder={
                trigger.hasSecret
                  ? "Paste a new secret to replace it"
                  : "Paste the signing secret"
              }
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
              required
            />
            <Button size="sm" type="submit" disabled={rotate.isPending}>
              Save secret
            </Button>
          </div>
        </form>
      )}
      {(reveal.error || rotate.error) && (
        <p role="alert" className="text-destructive text-xs">
          {failureSaid(reveal.error ?? rotate.error)}
        </p>
      )}
    </>
  );
}

/**
 * A new trigger, in a dialog stacked over the responsibility's own. The fields follow the kind: Slack
 * is a workspace, a mode and channels; every other kind is an event filter, plus a repository for
 * GitHub, senders for email, and a signing secret for the vendors that issue their own.
 */
export function NewTriggerDialog({
  goalId,
  botId,
  onClose,
  onCreated,
}: {
  goalId: string;
  botId: string;
  onClose: () => void;
  onCreated: (created: {
    trigger: TriggerRecord;
    secret: string | null;
  }) => void;
}) {
  const id = useId();
  const [kind, setKind] = useState<TriggerKind>("webhook");
  const [eventTypes, setEventTypes] = useState("");
  const [fieldPath, setFieldPath] = useState("");
  const [fieldEquals, setFieldEquals] = useState("");
  const [repository, setRepository] = useState("");
  const [senders, setSenders] = useState("");
  const [secret, setSecret] = useState("");
  const [teamId, setTeamId] = useState("");
  const [mode, setMode] = useState<SlackMode>("mention");
  const [phrases, setPhrases] = useState("");
  const [reactions, setReactions] = useState("");
  const [channels, setChannels] = useState("");
  const config = (): TriggerConfig =>
    triggerConfigOf({
      kind,
      eventTypes,
      fieldPath,
      fieldEquals,
      repository,
      senders,
      teamId,
      mode,
      phrases,
      reactions,
      channels,
    });
  // The triggers list and the shared-app requests both refetch from the write itself.
  const create = useMutation(createTriggerMutationOptions(queryClient));
  const placeholder: Record<TriggerKind, string> = {
    webhook: "deploy.finished (blank: any)",
    github: "issues.opened, pull_request",
    linear: "Issue.create, Comment",
    sentry: "issue.created, event_alert.triggered",
    pagerduty: "incident.triggered",
    email: "received",
    slack: "",
  };
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add trigger</DialogTitle>
          <DialogDescription>
            Something outside OpenBot that starts work on this goal.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
              direct child of DialogContent and keeps scrolling. */}
          <form
            id={`${id}-form`}
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate(
                {
                  responsibilityId: goalId,
                  input: {
                    config: config(),
                    ...(VENDOR_SECRET.has(kind) && secret ? { secret } : {}),
                  },
                },
                { onSuccess: onCreated },
              );
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${id}-kind`}>Trigger</FieldLabel>
                <Select
                  items={KIND_LABEL}
                  onValueChange={(value) => {
                    if (value) setKind(value as TriggerKind);
                  }}
                  value={kind}
                >
                  <SelectTrigger className="w-full" id={`${id}-kind`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(KIND_LABEL) as TriggerKind[]).map((value) => (
                      <SelectItem key={value} value={value}>
                        {KIND_LABEL[value]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>{KIND_HELP[kind]}</FieldDescription>
              </Field>
              {kind === "slack" ? (
                <FieldGroup className="sm:grid sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor={`${id}-team`}>
                      Slack team ID
                    </FieldLabel>
                    <Input
                      id={`${id}-team`}
                      required
                      placeholder="T0123ABCD"
                      value={teamId}
                      onChange={(event) => setTeamId(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-mode`}>Fire on</FieldLabel>
                    <Select
                      items={SLACK_MODE}
                      onValueChange={(value) => {
                        if (value) setMode(value as SlackMode);
                      }}
                      value={mode}
                    >
                      <SelectTrigger className="w-full" id={`${id}-mode`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(SLACK_MODE) as SlackMode[]).map(
                          (value) => (
                            <SelectItem key={value} value={value}>
                              {SLACK_MODE[value]}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  </Field>
                  {mode === "phrase" && (
                    <Field>
                      <FieldLabel htmlFor={`${id}-phrases`}>
                        Phrases (comma separated)
                      </FieldLabel>
                      <Input
                        id={`${id}-phrases`}
                        required
                        value={phrases}
                        onChange={(event) => setPhrases(event.target.value)}
                      />
                    </Field>
                  )}
                  {mode === "reaction" && (
                    <Field>
                      <FieldLabel htmlFor={`${id}-reactions`}>
                        Reactions (blank: any)
                      </FieldLabel>
                      <Input
                        id={`${id}-reactions`}
                        placeholder="eyes, rotating_light"
                        value={reactions}
                        onChange={(event) => setReactions(event.target.value)}
                      />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor={`${id}-channels`}>
                      Channel IDs (blank: all the Bot is in)
                    </FieldLabel>
                    <Input
                      id={`${id}-channels`}
                      placeholder="C0123ABCD"
                      value={channels}
                      onChange={(event) => setChannels(event.target.value)}
                    />
                  </Field>
                </FieldGroup>
              ) : (
                <FieldGroup className="sm:grid sm:grid-cols-2">
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor={`${id}-types`}>Event types</FieldLabel>
                    <Input
                      id={`${id}-types`}
                      placeholder={placeholder[kind]}
                      value={eventTypes}
                      onChange={(event) => setEventTypes(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-path`}>
                      Only when field
                    </FieldLabel>
                    <Input
                      id={`${id}-path`}
                      placeholder="data.team.key"
                      value={fieldPath}
                      onChange={(event) => setFieldPath(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-equals`}>equals</FieldLabel>
                    <Input
                      id={`${id}-equals`}
                      placeholder="ENG"
                      value={fieldEquals}
                      onChange={(event) => setFieldEquals(event.target.value)}
                    />
                  </Field>
                  {kind === "github" && (
                    <Field className="sm:col-span-2">
                      <FieldLabel htmlFor={`${id}-repo`}>
                        Repository (optional)
                      </FieldLabel>
                      <Input
                        id={`${id}-repo`}
                        placeholder="owner/name"
                        value={repository}
                        onChange={(event) => setRepository(event.target.value)}
                      />
                    </Field>
                  )}
                  {kind === "email" && (
                    <Field className="sm:col-span-2">
                      <FieldLabel htmlFor={`${id}-senders`}>
                        Allowed senders (blank: anyone)
                      </FieldLabel>
                      <Input
                        id={`${id}-senders`}
                        placeholder="ops@example.com, example.com"
                        value={senders}
                        onChange={(event) => setSenders(event.target.value)}
                      />
                    </Field>
                  )}
                  {VENDOR_SECRET.has(kind) && (
                    <Field className="sm:col-span-2">
                      <FieldLabel htmlFor={`${id}-secret`}>
                        Signing secret (can be added later)
                      </FieldLabel>
                      <Input
                        id={`${id}-secret`}
                        type="password"
                        autoComplete="new-password"
                        value={secret}
                        onChange={(event) => setSecret(event.target.value)}
                      />
                    </Field>
                  )}
                </FieldGroup>
              )}
            </FieldGroup>
          </form>
          <SharedAppNotice botId={botId} reason="trigger" />
          {create.error && (
            <p role="alert" className="text-destructive text-sm">
              {failureSaid(create.error)}
            </p>
          )}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={create.isPending}
            form={`${id}-form`}
            size="sm"
            type="submit"
          >
            {create.isPending ? "Adding…" : `Add ${KIND_LABEL[kind]} trigger`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
