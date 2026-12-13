import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { PageCard } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AgentProfile } from "@/lib/agents/queries";
import { addFocusMutationOptions } from "@/lib/bot-proactivity/mutations";
import {
  botChecks,
  followsChiefOfStaff,
  ownInterval,
} from "@/lib/bot-proactivity/queries";
import { failureSaid } from "@/lib/load-failure";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { queryClient } from "@/query-client";

/** As long as the API takes them (`CreateCheckInRequest`). */
const SUBJECT_MAX = 120;
const FOCUS_MAX = 1000;

/**
 * Add focus: one thing this Bot watches, in the person's words, and what to look for there. It
 * becomes a proactive check of the Bot, made in the person's own conversation with it, and looks as
 * often as the Bot's other focuses. On save, back to the Proactivity tab, where it is listed.
 */
export function AddFocusScreen({ agent }: { agent: AgentProfile }) {
  const id = useId();
  const navigate = useNavigate();
  const settings = useQuery(proactiveSettingsQueryOptions());
  const add = useMutation(addFocusMutationOptions(queryClient));
  const [subject, setSubject] = useState("");
  const [focus, setFocus] = useState("");
  const checks = botChecks(settings.data, agent.id);
  const back = {
    params: { agentId: agent.id },
    to: "/bots/$agentId/proactivity",
  } as const;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate(
          {
            botId: agent.id,
            subject,
            focus,
            ...(checks.length > 0 && !followsChiefOfStaff(checks)
              ? { intervalMinutes: ownInterval(checks) }
              : {}),
          },
          { onSuccess: () => void navigate(back) },
        );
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
              disabled={add.isPending || !subject.trim()}
              size="sm"
              type="submit"
            >
              {add.isPending ? "Adding…" : "Add focus"}
            </Button>
          </>
        }
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${id}-subject`}>What to watch</FieldLabel>
            <Input
              id={`${id}-subject`}
              maxLength={SUBJECT_MAX}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="My inbox"
              required
              value={subject}
            />
            <FieldDescription>
              A few words, like an inbox, a project or a document.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-focus`}>
              What to look for (optional)
            </FieldLabel>
            <Textarea
              id={`${id}-focus`}
              maxLength={FOCUS_MAX}
              onChange={(event) => setFocus(event.target.value)}
              placeholder="Customers waiting on a reply, and anything about renewals"
              value={focus}
            />
          </Field>
        </FieldGroup>
        {add.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(add.error)}
          </p>
        ) : null}
      </PageCard>
    </form>
  );
}
