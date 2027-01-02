import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { ORGANIZATION_INSTRUCTIONS_ENTRY } from "@/components/admin/admin-sections";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesign,
} from "@/lib/deployment/queries";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { saveOrganizationInstructionsMutationOptions } from "@/lib/organization-instructions/mutations";
import {
  instructionsLength,
  ORGANIZATION_INSTRUCTIONS_LIMIT,
  organizationInstructionsQueryOptions,
} from "@/lib/organization-instructions/queries";
import { useCurrentOrganizationInWords } from "@/lib/organizations/queries";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * Admin's Instructions for every Bot: what the organization tells every Bot in every conversation,
 * above each Bot's role and each person's own instructions (Claude's organization instructions,
 * Claude Code's managed CLAUDE.md). Only where the server keeps them (`organizationInstructions`);
 * anywhere else Admin has no such page, and its address goes to Admin's overview, as Usage's does.
 */
export const Route = createFileRoute("/_authed/admin/instructions")({
  beforeLoad: async ({ context }) => {
    // A router built without the app's context, as some tests build, decides nothing here.
    if (!context.queryClient) return;
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (capabilities?.organizationInstructions !== true)
      throw redirect({ to: "/admin" });
  },
  component: OrganizationInstructionsPage,
});

const BACK = { label: "Admin", linkProps: { to: "/admin" as const } };

function OrganizationInstructionsPage() {
  const stored = useQuery(organizationInstructionsQueryOptions());
  const save = useMutation(
    saveOrganizationInstructionsMutationOptions(queryClient),
  );
  /*
   * Null until the admin types, so the box follows what is stored as it is read again, and Save
   * never writes an older text back over one saved elsewhere (as the person's own instructions do).
   */
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [saved, setSaved] = useState(false);
  const redesign = useRedesign();
  const organizationName = useCurrentOrganizationInWords();

  const text = draft ?? stored.data ?? "";
  const length = instructionsLength(text);
  const over = length > ORGANIZATION_INSTRUCTIONS_LIMIT;
  const unchanged = stored.data !== undefined && text.trim() === stored.data;

  const submit = () => {
    setProblem(null);
    setSaved(false);
    save.mutate(text, {
      onError: (thrown: Error) => setProblem(thrown),
      // The server trims: the box settles to what it kept, and follows what is stored again.
      onSuccess: () => {
        setDraft(null);
        setSaved(true);
      },
    });
  };

  const field = (
    <InstructionsField
      busy={save.isPending}
      length={length}
      onChange={(next) => {
        setDraft(next);
        setSaved(false);
      }}
      organizationName={organizationName}
      over={over}
      problem={problem}
      redesign={redesign}
      saved={saved}
      text={text}
    />
  );
  const actions = (
    <>
      <Button
        render={(props) => <Link {...props} to="/admin" />}
        // The new design's Cancel is a plain word beside the filled Save.
        variant={redesign ? "ghost" : "outline"}
      >
        Cancel
      </Button>
      <Button disabled={save.isPending || over || unchanged} type="submit">
        {save.isPending ? "Saving…" : "Save"}
      </Button>
    </>
  );

  return (
    <PageShell
      // The new design's Settings frame names the parent itself: "‹ Admin settings".
      {...(redesign ? {} : { backButton: BACK })}
      description="Every Bot in the organization follows these in every conversation."
      learnMore={
        <>
          They come before each Bot's role and each person's own instructions,
          and win where they disagree. They never let a Bot do more than your
          permissions and approvals allow. Everyone in the organization can read
          them.
        </>
      }
      title={ORGANIZATION_INSTRUCTIONS_ENTRY.title}
    >
      {stored.isPending ? (
        <NotReadYet
          loading="Loading the organization's instructions"
          read={stored}
          rows={2}
          said="Couldn't load the organization's instructions. Try again in a moment."
        />
      ) : stored.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(stored.error)}
        </p>
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!over && !unchanged && !save.isPending) submit();
          }}
        >
          {redesign ? (
            // The new design: the field on the page, no card, and Cancel and Save under it at its
            // right, in the design's 510px form column.
            <div className="max-w-[510px]">
              {field}
              <div className="mt-5 flex justify-end gap-2">{actions}</div>
            </div>
          ) : (
            <PageCard footer={actions}>
              <FieldGroup>{field}</FieldGroup>
            </PageCard>
          )}
        </form>
      )}
    </PageShell>
  );
}

function InstructionsField({
  redesign,
  organizationName,
  text,
  length,
  over,
  busy,
  problem,
  saved,
  onChange,
}: {
  redesign: boolean;
  organizationName: string | undefined;
  text: string;
  length: number;
  over: boolean;
  busy: boolean;
  problem: Failure | null;
  saved: boolean;
  onChange: (text: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor="organization-instructions">
        {/* The new design names whose they are: "Instructions for Northstar". */}
        {redesign && organizationName
          ? `Instructions for ${organizationName}`
          : "Instructions"}
      </FieldLabel>
      {redesign ? null : (
        <FieldDescription>
          Write them the way you'd brief a new colleague. Leave the box empty to
          remove them.
        </FieldDescription>
      )}
      {/*
       * Grows with what it holds up to a bound, then scrolls inside: at 3,000 characters
       * it otherwise ran past the window and pushed the count and Save out of sight. In
       * the new design it starts at the design's seven lines (168px), which the page's
       * field style would otherwise bring down to one.
       */}
      <Textarea
        className="max-h-96 min-h-48 overflow-y-auto"
        disabled={busy}
        id="organization-instructions"
        onChange={(event) => onChange(event.target.value)}
        placeholder="Write in British English. Sign off every email with 'Regards, Acme'."
        style={redesign ? { minHeight: 168 } : undefined}
        value={text}
      />
      <div className="flex flex-row items-center justify-between gap-4">
        <p
          className={
            over ? "text-destructive text-xs" : "text-muted-foreground text-xs"
          }
        >
          {length.toLocaleString("en-US")} of{" "}
          {ORGANIZATION_INSTRUCTIONS_LIMIT.toLocaleString("en-US")} characters
        </p>
        {/* One line, and only the news: Saved until the next keystroke, or the server's refusal. */}
        {problem ? (
          <span className="text-destructive text-xs" role="alert">
            {failureSaid(problem)}
          </span>
        ) : saved ? (
          <span className="text-muted-foreground text-xs">Saved</span>
        ) : null}
      </div>
    </Field>
  );
}
