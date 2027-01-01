import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { BotSkillInput, BotSkillNewFile } from "@/lib/api/generated/model";
import { createBotSkillMutationOptions } from "@/lib/bot-determined/mutations";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { DETERMINED_SCOPE } from "./determined-files";
import { FileHeader } from "./file-viewer";

/** A file's bytes as base64, the way createBotSkill takes a file that isn't text. */
function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** One line for front matter: quoted where YAML would read it as something else. */
function yamlLine(text: string) {
  const one = text.replace(/\s+/g, " ").trim();
  return /^[\w .,'()/-]*$/.test(one) && !/^[-?]/.test(one)
    ? one
    : JSON.stringify(one);
}

/**
 * SKILL.md for a new skill: front matter with its name and when to use it, then its instructions, as
 * Agent Skills write one (name and description are what the Bot sees before it opens the skill).
 */
export function skillMarkdown(
  name: string,
  description: string,
  instructions: string,
) {
  const front = [`name: ${yamlLine(name)}`];
  if (description.trim()) front.push(`description: ${yamlLine(description)}`);
  return `---\n${front.join("\n")}\n---\n${instructions.trim()}\n`;
}

/**
 * What createBotSkill takes for a new skill: its SKILL.md from the name, when to use it and its
 * instructions, and each reference file's bytes. Bot Admin's form and Bot settings' New skill page
 * both send this, so a skill made on either is the same skill. Throws where a file can't be read.
 */
export async function newSkillInput(
  name: string,
  description: string,
  instructions: string,
  files: readonly File[],
): Promise<BotSkillInput> {
  const references: BotSkillNewFile[] = await Promise.all(
    files.map(async (file) => ({
      path: file.name,
      contentBase64: await base64Of(file),
    })),
  );
  return {
    name: name.trim(),
    files: [
      {
        path: "SKILL.md",
        text: skillMarkdown(name, description, instructions),
      },
      ...references,
    ],
  };
}

/**
 * New skill in determined/: a name, when the Bot should use it, its instructions, and any reference
 * files beside them (a PDF, a template). Only this Bot gets it. On save, its SKILL.md opens.
 */
export function NewSkillForm({
  botId,
  onCancel,
  onCreated,
}: {
  botId: string;
  onCancel: () => void;
  onCreated: (slug: string) => void;
}) {
  const create = useMutation(createBotSkillMutationOptions(queryClient));
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [readFailure, setReadFailure] = useState<Failure>();
  const ids = { name: useId(), when: useId(), text: useId(), files: useId() };
  const ready = name.trim() !== "" && instructions.trim() !== "";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || create.isPending) return;
    setReadFailure(undefined);
    let input: BotSkillInput;
    try {
      input = await newSkillInput(name, description, instructions, files);
    } catch (failure) {
      setReadFailure(failureOf(failure, "Couldn't read one of the files."));
      return;
    }
    create.mutate(
      { botId, input },
      { onSuccess: (skill) => onCreated(skill.slug) },
    );
  };

  return (
    <article className="flex flex-col gap-3" data-determined-file="new">
      <FileHeader
        meta="Only this Bot gets it. It reaches the Bot's next conversation."
        path="/determined/skills/"
        scope={DETERMINED_SCOPE}
        title="New skill"
        tone="determined"
      />
      <form
        aria-label="New skill"
        className="flex flex-col gap-4 border-t pt-3"
        onSubmit={(event) => void submit(event)}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={ids.name}>Name</FieldLabel>
            <Input
              id={ids.name}
              maxLength={64}
              onChange={(event) => setName(event.target.value)}
              placeholder="Pipeline review"
              required
              value={name}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={ids.when}>When to use it</FieldLabel>
            <FieldDescription>
              One line the Bot reads to decide when this skill applies.
            </FieldDescription>
            <Input
              id={ids.when}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="When someone asks for the weekly pipeline review"
              value={description}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={ids.text}>Instructions</FieldLabel>
            <Textarea
              className="min-h-48"
              id={ids.text}
              onChange={(event) => setInstructions(event.target.value)}
              required
              value={instructions}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={ids.files}>Reference files</FieldLabel>
            <FieldDescription>
              Optional. Files the skill works from, such as a PDF or a template.
            </FieldDescription>
            <Input
              id={ids.files}
              multiple
              onChange={(event) =>
                setFiles(Array.from(event.target.files ?? []))
              }
              type="file"
            />
          </Field>
        </FieldGroup>
        {create.error || readFailure ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(create.error ?? readFailure)}
          </p>
        ) : null}
        <div className="flex justify-end gap-1.5">
          <Button
            disabled={create.isPending}
            onClick={onCancel}
            size="sm"
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button disabled={!ready || create.isPending} size="sm" type="submit">
            {create.isPending ? "Adding…" : "Add skill"}
          </Button>
        </div>
      </form>
    </article>
  );
}
