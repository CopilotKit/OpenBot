import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { IconExternalLink } from "@/components/icons";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { addProjectInstructionsMutationOptions } from "@/lib/imports/mutations";
import { PROJECT_PROMPT } from "@/lib/imports/project-prompt";
import { importQueryOptions } from "@/lib/imports/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useOnePress } from "@/lib/one-press";
import { queryClient } from "@/query-client";

export const Route = createFileRoute(
  "/_authed/settings/imports_/$importId/projects/$botId",
)({
  component: ProjectPage,
});

/** Where a source's projects are opened, for the step that says to open one. */
const SOURCE_HOME: Record<string, string> = {
  chatgpt: "https://chatgpt.com/",
};

/** The longest answer the server takes (the spec's `answer`, maxLength 100000). */
const ANSWER_LIMIT = 100_000;

/**
 * A project that came over as a Bot without its name and instructions (ChatGPT's export holds
 * neither): the project prompt to copy into a chat in the project there, and a box for its answer,
 * which gives the Bot the project's name and instructions word for word.
 *
 * WHAT THE LEADERS DO, and this follows. No importer brings a project's instructions; Claude's and
 * Gemini's imports leave projects to be set up again by hand, and bring what an export lacks by a
 * prompt to copy and an answer to paste back (claude.com/import-memory,
 * support.google.com/gemini/answer/16868299), on one screen, saved at once. So does this.
 */
function ProjectPage() {
  const { importId, botId } = Route.useParams();
  const query = useQuery(importQueryOptions(importId));
  const navigate = useNavigate();
  const add = useMutation(addProjectInstructionsMutationOptions(queryClient));
  const [answer, setAnswer] = useState("");
  const answerId = useId();
  // One press at a time; the same paste pressed again goes with the same key, answered as the first.
  const once = useOnePress();

  const back = {
    label: "Import",
    linkProps: {
      to: "/settings/imports/$importId",
      params: { importId },
    } as const,
  };
  const one = query.data;
  const project = one?.summary?.projects?.find((each) => each.botId === botId);

  if (query.isPending)
    return (
      <PageShell backButton={back} title="Project">
        {null}
      </PageShell>
    );
  if (query.error || !one || !project)
    return (
      <PageShell backButton={back} title="Project">
        <p className="text-destructive text-sm" role="alert">
          {query.error
            ? loadFailure(
                query.error,
                "Couldn't load this project. Try again in a moment.",
              )
            : "This project isn't in that import."}
        </p>
      </PageShell>
    );

  const from = one.sourceName ?? "the other assistant";
  const home = one.source ? SOURCE_HOME[one.source] : undefined;
  const pasted = answer.trim().length > 0;
  const submit = () =>
    once.press((done) =>
      add.mutate(
        { importId, botId, answer, key: once.keyFor(answer) },
        {
          onSuccess: () =>
            navigate({
              to: "/settings/imports/$importId",
              params: { importId },
            }),
          onSettled: done,
        },
      ),
    );

  return (
    <PageShell
      backButton={back}
      description={`${from}'s export brought this project's conversations, but not its name or its instructions. Ask the project for them, and paste the answer here.`}
      title={project.name}
    >
      <PageSection
        action={<CopyButton label="Copy the prompt" text={PROJECT_PROMPT} />}
        title="Ask the project"
      >
        <ol className="mt-2 flex flex-col gap-2.5 text-sm">
          <Step number={1}>
            <span className="flex flex-col gap-1">
              <span>In {from}, open a new chat in this project.</span>
              {home ? (
                <span>
                  <a
                    className="text-foreground underline underline-offset-4"
                    href={home}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Open {from}
                    <IconExternalLink className="ml-0.5 inline size-3.5" />
                  </a>
                </span>
              ) : null}
            </span>
          </Step>
          <Step number={2}>Copy this prompt, paste it there and send it.</Step>
          <Step number={3}>Copy its whole answer and paste it below.</Step>
        </ol>
        {/* Read-only, so it scrolls, takes focus and can be selected by hand where Copy is refused. */}
        <Textarea
          aria-label="The project prompt"
          className="mt-4 h-48 resize-none font-mono text-muted-foreground text-xs leading-relaxed md:text-xs"
          readOnly
          value={PROJECT_PROMPT}
        />
      </PageSection>

      <PageSection
        description="The Bot takes the project's name and instructions from it, word for word."
        title="Paste the answer"
      >
        <form
          className="mt-2 flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (pasted && !add.isPending) submit();
          }}
        >
          <Field>
            <FieldLabel htmlFor={answerId}>Answer</FieldLabel>
            <Textarea
              className="min-h-48"
              disabled={add.isPending}
              id={answerId}
              maxLength={ANSWER_LIMIT}
              onChange={(event) => setAnswer(event.target.value)}
              placeholder="Paste the whole answer here, code block and all."
              value={answer}
            />
          </Field>
          <div className="flex flex-row items-center justify-end gap-3">
            {add.error ? (
              <span className="text-destructive text-xs" role="alert">
                {failureSaid(add.error)}
              </span>
            ) : add.isPending ? (
              <span className="text-muted-foreground text-xs" role="status">
                Reading the answer…
              </span>
            ) : null}
            <Button disabled={!pasted || add.isPending} size="sm" type="submit">
              Add name and instructions
            </Button>
          </div>
        </form>
      </PageSection>

      {project.instructions === "added" ? (
        <p className="mt-6 text-muted-foreground text-sm">
          This project already has its name and instructions. Pasting a new
          answer replaces them.{" "}
          <Link
            className="text-foreground underline underline-offset-4"
            params={{ agentId: botId }}
            to="/bots/$agentId"
          >
            Open the Bot
          </Link>
        </p>
      ) : null}
    </PageShell>
  );
}

function Step({
  number,
  children,
}: {
  number: number;
  children: React.ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5">
      <span
        aria-hidden="true"
        className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground text-xs tabular-nums"
      >
        {number}
      </span>
      <span className="pt-px text-pretty">{children}</span>
    </li>
  );
}
