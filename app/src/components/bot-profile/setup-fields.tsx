import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type * as React from "react";
import { useId, useState } from "react";
import type { ZodType } from "zod";
import {
  IconId,
  IconNotes,
  IconPlugConnected,
  IconTag,
  IconTextCaption,
} from "@/components/icons";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  type AgentFormValues,
  agentEndpointSchema,
  agentFormSchema,
  botChange,
} from "@/lib/agents/form";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import {
  INSTRUCTIONS_ELSEWHERE_SAID,
  type InstructionsHome,
  instructionsElsewhere,
  ownInstructionsOf,
  useBotInstructionsText,
} from "@/lib/bot-determined/instructions-text";
import { isComposing } from "@/lib/composing";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** The text a Bot's Setup edits, one screen each (`/bots/$agentId/setup/<slug>`). */
type TextField = "name" | "title" | "roleDescription" | "instructions";

export type SetupField = {
  /** Its address under the Bot's Setup. */
  slug: string;
  field: TextField | "endpoint";
  label: string;
  icon: typeof IconId;
  /** Said under the screen's title, where the label alone doesn't say what the field is for. */
  description?: string;
  /** An example in the empty field, so a person sees the kind of answer it takes. */
  placeholder?: string;
  multiline?: boolean;
  /** A web address: the URL keyboard, monospace like the row it edits, nothing corrected. */
  address?: boolean;
  /** The same limits the server enforces, checked before anything is sent. */
  schema: ZodType<string>;
};

/** Who the Bot is: the Identity rows, in their order. */
export const IDENTITY_FIELDS: readonly SetupField[] = [
  {
    slug: "name",
    field: "name",
    label: "Name",
    icon: IconId,
    // An example, said as one, as New Bot's name says it: a bare name read as typed.
    placeholder: "Like Expense Review",
    schema: agentFormSchema.shape.name,
  },
  {
    slug: "title",
    field: "title",
    label: "Title",
    icon: IconTag,
    placeholder: "Research, marketing, admin",
    schema: agentFormSchema.shape.title,
  },
  {
    slug: "what-it-does",
    field: "roleDescription",
    // Not "Role": beside "Title" it read as a second job title, when it is the standing
    // instruction the Bot carries into every channel. The create dialog says the same.
    // The starter Bot is the exception: this is what it does, for the person, and what it is
    // told is the row below.
    label: "What it does",
    icon: IconTextCaption,
    placeholder: "What should this Bot help with?",
    multiline: true,
    schema: agentFormSchema.shape.roleDescription,
  },
  {
    // What the Bot is told, kept apart from What it does, for any Bot the person may change: the
    // starter Bot's row, and the same row on every other Bot (`identityFieldsOf`).
    slug: "instructions",
    field: "instructions",
    label: "Instructions",
    icon: IconNotes,
    placeholder: "What should this Bot always keep in mind?",
    multiline: true,
    schema: agentFormSchema.shape.instructions.unwrap(),
  },
];

/**
 * Where the Bot runs, for a Bot at an address of its own: the Connection section's first row. The
 * form's own check, and not empty (`agentEndpointSchema`).
 */
export const AGENT_URL_FIELD: SetupField = {
  slug: "agent-url",
  field: "endpoint",
  label: "Agent URL",
  icon: IconPlugConnected,
  description: "This Bot’s replies come from the agent at this address.",
  address: true,
  schema: agentEndpointSchema,
};

/** Whether a Bot runs at an address of its own, the one thing its Connection section is about. */
export function hasConnection(agent: AgentProfile): boolean {
  return Boolean(agent.endpoint) && !agent.builtIn;
}

/** Where a Bot keeps what it is told, once known (`useBotInstructionsText`). */
type Told = { home: InstructionsHome; known: boolean };

/**
 * The Identity rows this Bot has. Instructions, kept apart from What it does, for any Bot the person
 * may change, and for anybody else where the Bot's own instructions are sent to them. None where its
 * INSTRUCTIONS.md has taken over (Bot Admin): the file and its editor are where they change, and a
 * second field for the same thing would change nothing the Bot follows. None until that is known.
 */
export function identityFieldsOf(
  agent: AgentProfile,
  told: Told,
): readonly SetupField[] {
  const instructions =
    told.known &&
    told.home !== "file" &&
    agent.ownInstructionsInUse !== false &&
    (agent.canManage || ownInstructionsOf(agent) !== undefined);
  return IDENTITY_FIELDS.filter(
    ({ field }) => field !== "instructions" || instructions,
  );
}

/** The field at `slug` for this Bot, or undefined when it has none there. */
function fieldOf(
  agent: AgentProfile,
  slug: string,
  told: Told,
): SetupField | undefined {
  if (slug === AGENT_URL_FIELD.slug)
    return hasConnection(agent) ? AGENT_URL_FIELD : undefined;
  return identityFieldsOf(agent, told).find((entry) => entry.slug === slug);
}

/**
 * What a field holds, as a person reads it. The subtitle as it reads everywhere else
 * (lib/agents/subtitle.ts): saved back unchanged, it stays as stored (`savedPatch`). Instructions are
 * what the Bot is told: its own, else What it does, which a Bot that has none of its own runs on.
 */
export function shownValue(agent: AgentProfile, entry: SetupField): string {
  if (entry.field === "title") return shownSubtitle(agent.title);
  if (entry.field === "instructions")
    return ownInstructionsOf(agent) ?? agent.roleDescription;
  return agent[entry.field] ?? "";
}

/** Link props for a field's own screen. */
export function setupFieldLink(agentId: string, slug: string) {
  return {
    to: "/bots/$agentId/setup/$field",
    params: { agentId, field: slug },
  } as const;
}

/** Link props for the Bot's Setup, where each field's screen leads back to. */
export function setupLink(agentId: string) {
  return { to: "/bots/$agentId/setup", params: { agentId } } as const;
}

/**
 * The change a save sends, or null when there is nothing to send. The subtitle saved back as shown
 * stays as stored: the Bot is told the stored subtitle, and a save of the shown wording would change
 * that. The same address saved back changes nothing, so it is not sent to be checked again.
 */
function savedPatch(
  agent: AgentProfile,
  entry: SetupField,
  value: string,
): Partial<AgentFormValues> | null {
  if (entry.field === "endpoint")
    return value === agent.endpoint ? null : { endpoint: value };
  if (entry.field === "title")
    return {
      title: value === shownSubtitle(agent.title) ? agent.title : value,
    };
  return { [entry.field]: value };
}

/**
 * One text field of a Bot's Setup, on a screen of its own: back to Setup, the field in a card, and
 * Cancel and Save under it. Validated against the same limits the server enforces. What is wrong
 * shows under the field, whether this check or the server's refusal found it, and the field is
 * marked invalid and described by it only while it is shown. Enter saves a single-line field, but
 * not the Enter that confirms a composed character, which would save the value before the person
 * finished typing it. Saved, it goes back to Setup, where the row reads the server's answer.
 */
export function BotSetupFieldPage({
  agentId,
  slug,
}: {
  agentId: string;
  slug: string;
}) {
  const bot = useQuery(agentQueryOptions(agentId));
  const agent = bot.data;
  const told = useBotInstructionsText(agent);
  const entry = agent ? fieldOf(agent, slug, told) : undefined;
  return (
    <PageShell
      backButton={{ label: "Setup", linkProps: setupLink(agentId) }}
      description={entry?.description}
      title={entry?.label ?? "Setup"}
    >
      {bot.isPending || (agent && !told.known) ? null : bot.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            bot.error,
            "Couldn't open this Bot. It may not be shared with you.",
          )}
        </p>
      ) : !agent || !entry ? (
        <p className="text-muted-foreground text-sm">
          This Bot has no such setting.
        </p>
      ) : !agent.canManage ? (
        <p className="text-muted-foreground text-sm">
          Only whoever manages this Bot can change it.
        </p>
      ) : (
        <FieldForm agent={agent} entry={entry} />
      )}
    </PageShell>
  );
}

function FieldForm({
  agent,
  entry,
}: {
  agent: AgentProfile;
  entry: SetupField;
}) {
  const navigate = useNavigate();
  return (
    <SetupFieldForm
      agent={agent}
      cancel={
        <Button
          render={(props) => <Link {...props} {...setupLink(agent.id)} />}
          variant="outline"
        >
          Cancel
        </Button>
      }
      entry={entry}
      onDone={() => navigate(setupLink(agent.id))}
    />
  );
}

/**
 * The form of one text field of a Bot's Setup: the field's own screen draws it, and so does Bot
 * settings' page for the same field (the Agent URL), so there is one check and one write. `onDone`
 * is where a save (or a save of nothing changed) goes; `cancel` is the way back the screen offers.
 */
export function SetupFieldForm({
  agent,
  entry,
  onDone,
  cancel,
}: {
  agent: AgentProfile;
  entry: SetupField;
  onDone: () => unknown;
  cancel: React.ReactNode;
}) {
  const update = useMutation(updateAgentMutationOptions(queryClient));
  // What the field held when the screen opened: saved unchanged, nothing is sent.
  const [opened] = useState(() => shownValue(agent, entry));
  const [draft, setDraft] = useState(opened);
  // A refused save is kept whole, not as its words, so a hold is drawn calmly (`failureSaid`).
  const [error, setError] = useState<Failure | null>(null);
  const fieldId = useId();
  const errorId = useId();
  const [field, setField] = useState<
    HTMLInputElement | HTMLTextAreaElement | null
  >(null);
  const back = async () => {
    await onDone();
  };
  const refuse = (failure: Failure) => {
    setError(failure);
    field?.focus();
  };
  const submit = async () => {
    const parsed = entry.schema.safeParse(draft);
    if (!parsed.success) {
      refuse({
        message:
          parsed.error.issues[0]?.message ?? "Check this field and try again.",
      });
      return;
    }
    const patch =
      parsed.data === opened.trim()
        ? null
        : savedPatch(agent, entry, parsed.data);
    try {
      // Only this field, and only when it changed: every other one stays as the server has it.
      if (patch)
        await update.mutateAsync({
          agentId: agent.id,
          input: botChange(patch),
        });
      await back();
    } catch (failure) {
      refuse(
        instructionsElsewhere(failure)
          ? { message: INSTRUCTIONS_ELSEWHERE_SAID }
          : failureOf(failure, "Couldn't save. Try again."),
      );
    }
  };
  const invalid = error
    ? { "aria-invalid": true, "aria-describedby": errorId }
    : {};
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <PageCard
        footer={
          <>
            {cancel}
            <Button disabled={update.isPending} type="submit">
              {update.isPending ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        <Field>
          <FieldLabel htmlFor={fieldId}>{entry.label}</FieldLabel>
          {entry.multiline ? (
            <Textarea
              autoFocus
              /*
               * Grows with what it holds up to a bound, then scrolls inside, as the dialog's body
               * did: at 5000 characters it otherwise ran several screens long and pushed Save, and
               * a refusal under it, out of reach.
               */
              className="max-h-80 overflow-y-auto"
              id={fieldId}
              onChange={(event) => setDraft(event.target.value)}
              ref={setField}
              rows={8}
              value={draft}
              {...invalid}
            />
          ) : (
            <Input
              autoFocus
              id={fieldId}
              onChange={(event) => setDraft(event.target.value)}
              // Enter saves, but the Enter that confirms a composed character is not a save.
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (!isComposing(event)) void submit();
              }}
              ref={setField}
              value={draft}
              {...invalid}
              {...(entry.address
                ? {
                    autoCapitalize: "off",
                    autoComplete: "off",
                    autoCorrect: "off",
                    className: "font-mono",
                    inputMode: "url" as const,
                    spellCheck: false,
                    type: "url",
                  }
                : {})}
            />
          )}
          {error ? (
            <p className="text-destructive text-sm" id={errorId} role="alert">
              {failureSaid(error)}
            </p>
          ) : null}
        </Field>
      </PageCard>
    </form>
  );
}

/**
 * Who a Bot is, as fields you edit in place, with one Save: Name, Title, What it does, and
 * Instructions, what it is told, unless its INSTRUCTIONS.md has taken over (`identityFieldsOf`). For
 * whoever manages the Bot; anybody else reads the rows. An edit to Instructions sends them alone
 * (`ownInstructions`), and an edit to What it does never touches them. A Bot that keeps its
 * instructions elsewhere (the Chief of Staff) is refused, and the refusal shows on the field.
 *
 * Before, each was a row that opened a screen of its own, so renaming a Bot and giving it a title
 * took two trips. Each field keeps its screen (`BotSetupFieldPage`) for an address that links to it.
 *
 * Checked against the same limits the server enforces, every field before anything is sent. What is
 * wrong shows under its field, and a refused save under the form. Only what changed is sent, in one
 * update. Enter in a one-line field saves, but not the Enter that confirms a composed character.
 */
export function IdentityForm({ agent }: { agent: AgentProfile }) {
  const fields = identityFieldsOf(agent, useBotInstructionsText(agent));
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const shown = Object.fromEntries(
    fields.map((entry) => [entry.slug, shownValue(agent, entry)]),
  );
  const [drafts, setDrafts] = useState<Record<string, string>>(shown);
  /*
   * What each field held when its draft was last in step with the Bot. When the Bot changes from
   * elsewhere while the page is open (another tab, the Bot itself, a teammate), a field nobody has
   * typed in takes the new value, so Save never sends back the old one. A field being edited keeps
   * what is typed in it.
   */
  const [base, setBase] = useState<Record<string, string>>(shown);
  if (fields.some((entry) => shown[entry.slug] !== base[entry.slug])) {
    setDrafts((current) =>
      Object.fromEntries(
        fields.map((entry) => [
          entry.slug,
          current[entry.slug] === base[entry.slug]
            ? (shown[entry.slug] ?? "")
            : (current[entry.slug] ?? ""),
        ]),
      ),
    );
    setBase(shown);
  }
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A refused save is kept whole, not as its words, so a hold is drawn calmly (`failureSaid`).
  const [refused, setRefused] = useState<Failure | null>(null);
  const [saved, setSaved] = useState(false);
  const baseId = useId();
  const draftOf = (entry: SetupField) =>
    drafts[entry.slug] ?? shownValue(agent, entry);
  const changed = fields.filter(
    (entry) => draftOf(entry) !== shownValue(agent, entry),
  );
  const submit = async () => {
    setRefused(null);
    const found: Record<string, string> = {};
    let patch: Partial<AgentFormValues> = {};
    for (const entry of changed) {
      const parsed = entry.schema.safeParse(draftOf(entry));
      if (!parsed.success) {
        found[entry.slug] =
          parsed.error.issues[0]?.message ?? "Check this field and try again.";
        continue;
      }
      patch = { ...patch, ...savedPatch(agent, entry, parsed.data) };
    }
    setErrors(found);
    const first = fields.find((entry) => found[entry.slug]);
    if (first) {
      document.getElementById(`${baseId}-${first.slug}`)?.focus();
      return;
    }
    if (changed.length === 0) return;
    try {
      // Only the fields changed here; one nobody touched stays as the server has it now.
      await update.mutateAsync({
        agentId: agent.id,
        input: botChange(patch),
      });
      setSaved(true);
    } catch (failure) {
      if (instructionsElsewhere(failure)) {
        // Instructions this Bot doesn't keep here: the save is refused whole, said on that field.
        setErrors({ instructions: INSTRUCTIONS_ELSEWHERE_SAID });
        document.getElementById(`${baseId}-instructions`)?.focus();
        return;
      }
      setRefused(failureOf(failure, "Couldn't save. Try again."));
    }
  };
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <PageCard
        className="mt-4"
        footer={
          <>
            {saved && changed.length === 0 ? (
              <span
                className="mr-auto self-center text-muted-foreground text-sm"
                role="status"
              >
                Saved.
              </span>
            ) : null}
            <Button
              disabled={update.isPending || changed.length === 0}
              type="submit"
            >
              {update.isPending ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        <FieldGroup>
          {fields.map((entry) => {
            const id = `${baseId}-${entry.slug}`;
            const error = errors[entry.slug];
            const errorId = `${id}-error`;
            const common = {
              id,
              onChange: (
                event: React.ChangeEvent<
                  HTMLInputElement | HTMLTextAreaElement
                >,
              ) => {
                const value = event.target.value;
                setSaved(false);
                setDrafts((current) => ({ ...current, [entry.slug]: value }));
              },
              placeholder: entry.placeholder,
              value: draftOf(entry),
              ...(error
                ? { "aria-invalid": true, "aria-describedby": errorId }
                : {}),
            };
            return (
              <Field key={entry.slug}>
                <FieldLabel htmlFor={id}>{entry.label}</FieldLabel>
                {entry.multiline ? (
                  // Grows with what it holds up to a bound, then scrolls inside.
                  <Textarea
                    className="max-h-80 overflow-y-auto"
                    rows={3}
                    {...common}
                  />
                ) : (
                  <Input
                    // Enter saves, but the Enter that confirms a composed character is not a save.
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      if (!isComposing(event)) void submit();
                    }}
                    {...common}
                  />
                )}
                {error ? <FieldError id={errorId}>{error}</FieldError> : null}
              </Field>
            );
          })}
        </FieldGroup>
        {refused ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(refused)}
          </p>
        ) : null}
      </PageCard>
    </form>
  );
}
