import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconPlayerPause } from "@/components/icons";
import { PageSection } from "@/components/layout/page-shell";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { type Failure, failureSaid } from "@/lib/load-failure";
import {
  NOTE_MAX_CHARACTERS,
  proactivityNoteQueryOptions,
  proactivityPauseQueryOptions,
  turnBackOnMutationOptions,
  writeNoteMutationOptions,
} from "@/lib/proactive";
import { queryClient } from "@/query-client";
import { ProactiveResearchSettings, SuggestionsInbox } from "./proactive-panel";

/** Characters as the API counts them: code points, so an emoji is one. */
const characters = (text: string) => [...text].length;

/**
 * A Bot's Proactivity for the person: whether it is paused, what it raised, its check-ins, and what
 * it has learned is and isn't worth raising.
 */
export function ProactivityPage({ agentId }: { agentId: string }) {
  return (
    <>
      <PausedNotice agentId={agentId} />
      <SuggestionsInbox agentId={agentId} />
      <LearnedNote agentId={agentId} />
      <ProactiveResearchSettings agentId={agentId} />
    </>
  );
}

/**
 * Said when nothing the Bot raised got an answer for a while and it stopped checking, with the one
 * thing to do about it. ChatGPT and Gemini pause scheduled work a person ignores and offer to start
 * it again; this is the same, for one Bot and one person.
 */
export function PausedNotice({ agentId }: { agentId: string }) {
  const pause = useQuery(proactivityPauseQueryOptions(agentId));
  const turnBackOn = useMutation(turnBackOnMutationOptions(queryClient));
  if (!pause.data) return null;
  return (
    <Alert className="mt-6" variant="warning">
      <IconPlayerPause />
      <AlertTitle>Proactivity is paused</AlertTitle>
      <AlertDescription>
        {turnBackOn.error ? failureSaid(turnBackOn.error) : pause.data.why}
      </AlertDescription>
      <AlertAction>
        <Button
          disabled={turnBackOn.isPending}
          onClick={() => turnBackOn.mutate({ botId: agentId })}
          size="sm"
          variant="outline"
        >
          {turnBackOn.isPending ? "Turning on…" : "Turn back on"}
        </Button>
      </AlertAction>
    </Alert>
  );
}

/**
 * What the Bot has learned is and isn't worth raising, one point per line, as the person can read
 * and change it. Each Useful, Not useful, Hide and Work on it adds a line; every check-in of this Bot
 * reads it. Editable like ChatGPT's and Claude's memory, so a wrong lesson is one edit away.
 */
export function LearnedNote({
  agentId,
  titled = true,
}: {
  agentId: string;
  /** False on its own screen, whose title already names it. */
  titled?: boolean;
}) {
  const stored = useQuery(proactivityNoteQueryOptions(agentId));
  const save = useMutation(writeNoteMutationOptions(queryClient));
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [saved, setSaved] = useState(false);

  /*
   * The box holds the stored note until somebody types, and their typing after that (null is "not
   * edited"). A Useful or Not useful elsewhere on the page reads the note again, and the box follows
   * it while it is untouched.
   */
  const content = stored.data?.content;
  const text = draft ?? content ?? "";
  const count = characters(text.trim());
  const over = count > NOTE_MAX_CHARACTERS;
  const unchanged = content !== undefined && text === content;

  const submit = () => {
    setProblem(null);
    setSaved(false);
    save.mutate(
      { botId: agentId, content: text },
      {
        onError: (thrown: Error) => setProblem(thrown),
        onSuccess: () => {
          setDraft(null);
          setSaved(true);
        },
      },
    );
  };

  return (
    <PageSection
      description={
        titled
          ? "What this Bot has learned is and isn't worth raising for you. It reads this every time it checks in. Change anything that's wrong."
          : undefined
      }
      title={titled ? "What it has learned" : undefined}
    >
      {stored.isPending ? null : stored.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(stored.error)}
        </p>
      ) : (
        <div className="mt-4 flex flex-col gap-2">
          <Textarea
            aria-label="What it has learned"
            className="min-h-32"
            disabled={save.isPending}
            onChange={(event) => {
              setDraft(event.target.value);
              setSaved(false);
            }}
            placeholder="Nothing yet. Say Useful or Not useful on what it raises, or write it yourself, like: Only raise invoices over $1,000."
            value={text}
          />
          <div className="flex flex-row items-center justify-between gap-4">
            <p
              className={
                over
                  ? "text-destructive text-xs"
                  : "text-muted-foreground text-xs"
              }
            >
              {count} of {NOTE_MAX_CHARACTERS} characters
            </p>
            <div className="flex flex-row items-center gap-3">
              {problem ? (
                <span className="text-destructive text-xs" role="alert">
                  {failureSaid(problem)}
                </span>
              ) : saved ? (
                <span className="text-muted-foreground text-xs">Saved</span>
              ) : null}
              <Button
                disabled={save.isPending || over || unchanged}
                onClick={submit}
                size="sm"
              >
                Save
              </Button>
            </div>
          </div>
        </div>
      )}
    </PageSection>
  );
}
