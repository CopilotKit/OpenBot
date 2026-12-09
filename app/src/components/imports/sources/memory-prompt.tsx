import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { IconBrain } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-parts";
import { MemoryRow } from "@/components/memory/memories";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import type { ImportMemoriesRequestAssistant } from "@/lib/api/generated/model";
import {
  deploymentCapabilitiesQueryOptions,
  offersMemory,
} from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import {
  importMemoriesMutationOptions,
  type MemoryImportResult,
  memoriesQueryOptions,
} from "@/lib/memory";
import { useOnePress } from "@/lib/one-press";
import { queryClient } from "@/query-client";

/**
 * Bring memory over from another assistant by asking it: the memory prompt to copy, a box to paste
 * its answer into, and what came of it.
 *
 * WHAT THE LEADERS DO, and this follows. Claude's import (claude.com/import-memory) and Gemini's
 * (support.google.com/gemini/answer/16868299) show a prompt to copy, with a Copy button, and a box to
 * paste the answer into, on one screen, and add it at once; the person reviews what was added
 * afterwards and forgets what they don't want. So nothing here asks before saving: what was added
 * is listed straight after, each with the Memory page's own Edit and Forget.
 *
 * Where OpenBot keeps no memory (a single-person OpenBot, OpenBot Desktop), the server puts the facts
 * in the person's standing instructions instead, and this says so and links to them.
 *
 * A named export with no props, so the import screen only places it.
 */
export function MemoryPromptSourceSteps() {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const bring = useMutation(importMemoriesMutationOptions(queryClient));
  const [answer, setAnswer] = useState("");
  const [assistant, setAssistant] = useState<
    ImportMemoriesRequestAssistant | ""
  >("");
  const [result, setResult] = useState<MemoryImportResult | null>(null);
  const answerId = useId();
  const fromId = useId();
  /*
   * One press at a time, and the same paste pressed again (twice quickly, or again after it was
   * added) goes with the same key: the server answers with what the first press added.
   */
  const once = useOnePress();

  // The words below change with the edition, so they wait for it, as every screen's pending does.
  if (capabilities.isPending) return null;
  const keepsMemory = offersMemory(capabilities.data);
  const pasted = answer.trim().length > 0;

  const submit = () =>
    once.press((done) => {
      setResult(null);
      bring.mutate(
        {
          answer,
          ...(assistant ? { assistant } : {}),
          key: once.keyFor(`${assistant}\u001f${answer}`),
        },
        {
          onSuccess: (kept) => {
            setResult(kept);
            setAnswer("");
          },
          onSettled: done,
        },
      );
    });

  return (
    <>
      <PageSection
        action={<CopyButton label="Copy the prompt" text={MEMORY_PROMPT} />}
        description="Paste it into a new chat in ChatGPT, Claude, Gemini or Grok."
        title="Copy this prompt"
      >
        {/* Read-only, so it scrolls, takes focus and can be selected by hand where Copy is refused. */}
        <Textarea
          aria-label="The memory prompt"
          className="mt-2 h-56 resize-none font-mono text-muted-foreground text-xs leading-relaxed md:text-xs"
          readOnly
          value={MEMORY_PROMPT}
        />
      </PageSection>

      <PageSection
        description={
          keepsMemory
            ? "Paste its whole answer. Each fact becomes a memory all your Bots use, and the instructions it lists join your standing instructions."
            : "Paste its whole answer. What it knows about you, and the instructions it lists, join your standing instructions, which every Bot reads."
        }
        title="Paste the answer"
      >
        <form
          className="mt-2 flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (pasted && !bring.isPending) submit();
          }}
        >
          <Field>
            <FieldLabel htmlFor={fromId}>Where it's from</FieldLabel>
            <Select
              onValueChange={(value) => {
                const choice = ASSISTANTS.find((one) => one.value === value);
                if (choice) setAssistant(choice.value);
              }}
              value={assistant || null}
            >
              <SelectTrigger className="w-56" id={fromId}>
                <SelectValue>
                  {ASSISTANTS.find((one) => one.value === assistant)?.name ??
                    "Choose an assistant"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {ASSISTANTS.map((one) => (
                  <SelectItem key={one.value} value={one.value}>
                    {one.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription>
              Each memory says where it came from.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor={answerId}>Answer</FieldLabel>
            <Textarea
              className="min-h-48"
              disabled={bring.isPending}
              id={answerId}
              maxLength={ANSWER_LIMIT}
              onChange={(event) => setAnswer(event.target.value)}
              placeholder="Paste the whole answer here, code block and all."
              value={answer}
            />
          </Field>
          <div className="flex flex-row items-center justify-end gap-3">
            {bring.error ? (
              <span className="text-destructive text-xs" role="alert">
                {failureSaid(bring.error)}
              </span>
            ) : bring.isPending ? (
              <span className="text-muted-foreground text-xs" role="status">
                Reading the answer…
              </span>
            ) : null}
            <Button
              disabled={!pasted || bring.isPending}
              size="sm"
              type="submit"
            >
              {keepsMemory ? "Add to memory" : "Add to standing instructions"}
            </Button>
          </div>
        </form>
      </PageSection>

      {result ? <WhatWasAdded result={result} /> : null}
    </>
  );
}

/**
 * What the import kept, said once in a sentence, and each memory it added or changed, with the Memory
 * page's own row: Edit and Forget, so the person removes what they don't want right here.
 */
function WhatWasAdded({ result }: { result: MemoryImportResult }) {
  const inMemory = result.keptIn === "memory";
  // The live list, so a memory forgotten or edited here shows as it now is.
  const live = useQuery({
    ...memoriesQueryOptions(),
    enabled: inMemory && result.memories.length > 0,
  });
  const shown = live.data
    ? result.memories.flatMap(
        (memory) => live.data.find((one) => one.id === memory.id) ?? [],
      )
    : result.memories;
  return (
    <PageSection
      count={inMemory ? shown.length : undefined}
      description={<span role="status">{summary(result)}</span>}
      title={inMemory ? "Added to memory" : "Added to standing instructions"}
    >
      {inMemory ? (
        shown.length ? (
          <PageRows>
            {shown.map((memory, index) => (
              <Fragment key={memory.id}>
                {index > 0 ? <Separator /> : null}
                <MemoryRow botName="your Bot" memory={memory} />
              </Fragment>
            ))}
          </PageRows>
        ) : (
          <PageEmpty icon={IconBrain} title="Nothing new">
            Your Bots already know everything in that answer.
          </PageEmpty>
        )
      ) : null}
      {result.notes.length ? (
        <ul className="mt-3 flex flex-col gap-1 text-muted-foreground text-sm">
          {result.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      {!inMemory || result.instructions === "added" ? (
        <Button
          className="mt-4"
          render={<Link to="/settings" />}
          size="sm"
          variant="outline"
        >
          See standing instructions
        </Button>
      ) : null}
    </PageSection>
  );
}

/** The import's outcome in one or two sentences a person reads. */
export function summary(result: MemoryImportResult): string {
  const facts = result.added + result.unchanged + result.skipped;
  const counted = [
    result.added ? `${result.added} new` : null,
    result.unchanged ? `${result.unchanged} already known` : null,
    result.skipped ? `${result.skipped} left out` : null,
  ].filter(Boolean);
  const about =
    facts === 0
      ? null
      : result.keptIn === "memory"
        ? `${plural(facts, "memory", "memories")}: ${counted.join(", ")}.`
        : `${plural(facts, "fact", "facts")} about you: ${counted.join(", ")}.`;
  const instructions =
    result.instructions === "added"
      ? "Its instructions are in your standing instructions now."
      : result.instructions === "unchanged"
        ? "Its instructions were already in your standing instructions."
        : null;
  return [about, instructions].filter(Boolean).join(" ") || "Nothing new.";
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** The assistants the answer can say it came from, as the API names them. */
const ASSISTANTS: { value: ImportMemoriesRequestAssistant; name: string }[] = [
  { value: "chatgpt", name: "ChatGPT" },
  { value: "claude", name: "Claude" },
  { value: "gemini", name: "Gemini" },
  { value: "grok", name: "Grok" },
  { value: "copilot", name: "Copilot" },
  { value: "other", name: "Another assistant" },
];

/** The longest answer the server takes (the spec's `answer`, maxLength 100000). */
const ANSWER_LIMIT = 100_000;

/**
 * What the person copies into the other assistant. The same words as the server's `MEMORY_PROMPT`
 * (imports/importers/memory-prompt.ts in the backend), whose reader expects this shape: one code
 * block, an Instructions and a Memories section, one entry per line. Modelled on Claude's published
 * import prompt.
 */
export const MEMORY_PROMPT = `I'm moving to another assistant and want to bring what you know about me. List every memory you have stored about me, and any context you've learned about me from our past conversations. Preserve my words verbatim where possible.

Output everything in a single code block so I can easily copy it, in two sections:

## Instructions
How I've asked you to respond: tone, format, style, "always do X", "never do Y", corrections I've made to your behavior, and my custom instructions, word for word.

## Memories
Everything else: my name, location, job, family and interests; my projects, goals and recurring topics; the tools, languages and frameworks I use; my preferences; and any other context you have stored.

Write one entry per line, starting with "- ". Make each entry a full sentence that makes sense on its own. Do not summarize, group or omit any entries. After the code block, confirm whether that is the complete set or if any remain.`;
