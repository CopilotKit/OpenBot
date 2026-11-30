import {
  IconId,
  IconNotes,
  IconPlugConnected,
  IconTag,
  IconTextCaption,
} from "@/components/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ZodType } from "zod";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  type AgentFormValues,
  agentEndpointSchema,
  agentFormSchema,
  profileUpdateInput,
} from "@/lib/agents/form";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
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
    schema: agentFormSchema.shape.name,
  },
  {
    slug: "title",
    field: "title",
    label: "Title",
    icon: IconTag,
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
    multiline: true,
    schema: agentFormSchema.shape.roleDescription,
  },
  {
    // Only the starter Bot has this row. See `AgentProfile.instructions`.
    slug: "instructions",
    field: "instructions",
    label: "Instructions",
    icon: IconNotes,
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

/** The Identity rows this Bot has: Instructions only where the Bot carries them (the starter Bot). */
export function identityFieldsOf(agent: AgentProfile): readonly SetupField[] {
  return IDENTITY_FIELDS.filter(
    ({ field }) =>
      field !== "instructions" || typeof agent.instructions === "string",
  );
}

/** The field at `slug` for this Bot, or undefined when it has none there. */
function fieldOf(agent: AgentProfile, slug: string): SetupField | undefined {
  if (slug === AGENT_URL_FIELD.slug)
    return hasConnection(agent) ? AGENT_URL_FIELD : undefined;
  return identityFieldsOf(agent).find((entry) => entry.slug === slug);
}

/**
 * What a field holds, as a person reads it. The subtitle as it reads everywhere else
 * (lib/agents/subtitle.ts): saved back unchanged, it stays as stored (`savedPatch`).
 */
export function shownValue(agent: AgentProfile, entry: SetupField): string {
  if (entry.field === "title") return shownSubtitle(agent.title);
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
  const entry = agent ? fieldOf(agent, slug) : undefined;
  return (
    <PageShell
      backButton={{ label: "Setup", linkProps: setupLink(agentId) }}
      description={entry?.description}
      title={entry?.label ?? "Setup"}
    >
      {bot.isPending ? null : bot.error ? (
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
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const [draft, setDraft] = useState(() => shownValue(agent, entry));
  // A refused save is kept whole, not as its words, so a hold is drawn calmly (`failureSaid`).
  const [error, setError] = useState<Failure | null>(null);
  const fieldId = useId();
  const errorId = useId();
  const [field, setField] = useState<
    HTMLInputElement | HTMLTextAreaElement | null
  >(null);
  const back = () => navigate(setupLink(agent.id));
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
    const patch = savedPatch(agent, entry, parsed.data);
    try {
      if (patch)
        await update.mutateAsync({
          agentId: agent.id,
          input: profileUpdateInput(agent, patch),
        });
      await back();
    } catch (failure) {
      refuse(failureOf(failure, "Couldn't save. Try again."));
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
            <Button
              render={(props) => <Link {...props} {...setupLink(agent.id)} />}
              variant="outline"
            >
              Cancel
            </Button>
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
