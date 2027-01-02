import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  PageBackLink,
  PageShell,
  usePageBack,
} from "@/components/layout/page-shell";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { statusFill } from "@/components/ui/status-tint";
import { Textarea } from "@/components/ui/textarea";
import { sameValue } from "@/lib/changed-fields";
import {
  deletePlaygroundComponentMutationOptions,
  type PlaygroundDraftInput,
  playgroundName,
  publishPlaygroundMutationOptions,
  savePlaygroundDraftMutationOptions,
} from "@/lib/components/mutations";
import {
  type PlaygroundRecord,
  playgroundListQueryOptions,
} from "@/lib/components/queries";
import { SandboxedFrame } from "@/lib/copilot/sandboxed-frame";
import {
  type Failure,
  failureSaid,
  isHeld,
  loadFailure,
} from "@/lib/load-failure";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { cn } from "@/lib/utils";
import { NotReadYet } from "@/lib/value-unknown";

/**
 * New UI component, opened by the add button on UI components. Browser-authored components are
 * edited as drafts, previewed in the production sandbox renderer, and used by conversations only
 * after publishing. It was Playground, at `/admin/playground`, which still leads here
 * (`admin/playground.tsx`); the API still calls these components `playground`.
 */
export const Route = createFileRoute("/_authed/admin/components/new")({
  component: NewComponentPage,
});

const BACK = {
  label: "UI components",
  linkProps: { to: "/admin/components" },
} as const;

const STARTER = {
  slug: "",
  title: "",
  description: "",
  html: `<div class="card">\n  <h3 id="title">Untitled</h3>\n  <p id="body"></p>\n</div>`,
  css: `.card { font: 14px system-ui; border: 1px solid #e5e5e5; border-radius: 8px; padding: 12px; }\n.card h3 { margin: 0 0 4px; font-size: 15px; }`,
  jsFunctions: `// The arguments are on window.__args by the time this runs.\nconst args = window.__args || {};\ndocument.getElementById("title").textContent = args.title || "Untitled";\ndocument.getElementById("body").textContent = args.body || "";`,
  argumentSchema: `{\n  "type": "object",\n  "properties": {\n    "title": { "type": "string" },\n    "body": { "type": "string" }\n  }\n}`,
  sampleArguments: `{\n  "title": "A worked example",\n  "body": "Edit the panels on the left and this redraws."\n}`,
};

type Draft = typeof STARTER;

type JsonObjectResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; message: string };

type PlaygroundValidation =
  | { ok: true; input: PlaygroundDraftInput }
  | {
      ok: false;
      fields: { argumentSchema?: string; sampleArguments?: string };
    };

function jsonKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function parseJsonObject(raw: string, label: string): JsonObjectResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (thrown) {
    const reason =
      thrown instanceof SyntaxError ? thrown.message : "invalid JSON";
    return { ok: false, message: `${label} must be valid JSON: ${reason}` };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      ok: false,
      message: `${label} must be a JSON object, not ${jsonKind(value)}.`,
    };
  }

  return { ok: true, value: value as Record<string, unknown> };
}

export function validatePlaygroundDraft(draft: Draft): PlaygroundValidation {
  const schema = parseJsonObject(
    draft.argumentSchema,
    "Arguments (JSON Schema)",
  );
  const sample = parseJsonObject(draft.sampleArguments, "Sample arguments");
  if (!schema.ok || !sample.ok) {
    return {
      ok: false,
      fields: {
        ...(!schema.ok ? { argumentSchema: schema.message } : {}),
        ...(!sample.ok ? { sampleArguments: sample.message } : {}),
      },
    };
  }

  return {
    ok: true,
    input: {
      slug: draft.slug,
      title: draft.title,
      description: draft.description,
      html: draft.html,
      css: draft.css,
      jsFunctions: draft.jsFunctions,
      argumentSchema: schema.value,
      sampleArguments: sample.value,
    },
  };
}

/** A saved component as the editor holds it: its JSON as text, as somebody types it. */
function draftOf(component: PlaygroundRecord): Draft {
  return {
    slug: component.name.replace(/^custom_/, ""),
    title: component.title,
    description: component.draftDescription,
    html: component.draftHtml,
    css: component.draftCss,
    jsFunctions: component.draftJsFunctions,
    argumentSchema: JSON.stringify(component.draftArgumentSchema, null, 2),
    sampleArguments: JSON.stringify(component.sampleArguments, null, 2),
  };
}

function NewComponentPage() {
  const redesign = useRedesignDrawn();
  const [deleting, setDeleting] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const saved = useQuery(playgroundListQueryOptions());
  const components = saved.data;
  const [draft, setDraft] = useState<Draft>(STARTER);
  /*
   * The saved component the editor holds, as it was opened or last saved: what a save is compared
   * with, so it sends only what changed (`playgroundChange`), and never writes back a title or source
   * another tab or admin saved since. Null for a component not saved yet.
   */
  const [opened, setOpened] = useState<Draft | null>(null);
  // The component as the list reads it now. What the admin left alone follows a newer save (use-draft.ts).
  const stored = opened
    ? components?.find(
        (component) => component.name === playgroundName(opened.slug),
      )
    : undefined;
  if (opened && stored) {
    const live = draftOf(stored);
    if (!sameValue(live, opened)) {
      const followed = { ...draft };
      for (const field of Object.keys(live) as (keyof Draft)[])
        if (draft[field] === opened[field]) followed[field] = live[field];
      setOpened(live);
      setDraft(followed);
    }
  }
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const set = (field: keyof Draft) => (value: string) => {
    setError(null);
    setNotice(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const validation = validatePlaygroundDraft(draft);
  const sample = validation.ok ? validation.input.sampleArguments : null;

  /* Every write here reports into the same banner, so they share one failure handler. */
  const report = { onError: (thrown: Error) => setError(thrown) };
  const saveDraft = useMutation({
    ...savePlaygroundDraftMutationOptions(queryClient),
    ...report,
  });
  const publishDraft = useMutation({
    ...publishPlaygroundMutationOptions(queryClient),
    ...report,
  });
  const removeComponent = useMutation({
    ...deletePlaygroundComponentMutationOptions(queryClient),
    ...report,
  });
  const busy =
    saveDraft.isPending || publishDraft.isPending || removeComponent.isPending;
  const canWrite = Boolean(draft.slug && draft.title) && validation.ok && !busy;

  const input = (): PlaygroundDraftInput | null => {
    const current = validatePlaygroundDraft(draft);
    if (!current.ok) {
      setNotice(null);
      setError({
        message:
          Object.values(current.fields)[0] ??
          "Fix the JSON fields before saving.",
      });
      return null;
    }
    return current.input;
  };

  /*
   * What a save sends with the draft: the component as the editor opened it, parsed, while it is
   * still saved. One deleted since is made again whole.
   */
  const toSave = (payload: PlaygroundDraftInput) => {
    const base = opened && stored ? validatePlaygroundDraft(opened) : null;
    return { input: payload, opened: base?.ok ? base.input : null };
  };

  const save = () => {
    setError(null);
    setNotice(null);
    const payload = input();
    if (!payload) return;
    const sent = draft;
    saveDraft.mutate(toSave(payload), {
      onSuccess: () => {
        setNotice("Draft saved.");
        setOpened(sent);
      },
    });
  };

  const publish = () => {
    setError(null);
    setNotice(null);
    const payload = input();
    if (!payload) return;
    const sent = draft;
    publishDraft.mutate(toSave(payload), {
      onSuccess: () => {
        setNotice("Published.");
        setOpened(sent);
      },
    });
  };

  const load = (component: PlaygroundRecord) => {
    const loaded = draftOf(component);
    setOpened(loaded);
    setDraft(loaded);
  };

  const title = stored ? "Edit UI component" : "New UI component";
  const description =
    "Write a component and publish it without redeploying. Your edits are a draft. Conversations only show what is published.";
  const action = (
    <div className="flex gap-2">
      <Button
        disabled={!canWrite}
        onClick={save}
        size="sm"
        type="button"
        variant="outline"
      >
        Save draft
      </Button>
      <Button
        /* `publish` saves first, since publishing acts on the stored draft, not the editors. */
        disabled={!canWrite}
        onClick={publish}
        size="sm"
        type="button"
      >
        Publish
      </Button>
    </div>
  );
  const editor = (
    <>
      {error ? (
        <div
          className={cn(
            "border-border border-b px-6 py-2 text-sm",
            // OpenBot holding off is news, not a failure: no red band (lib/load-failure.tsx).
            isHeld(error)
              ? "bg-muted/40 text-muted-foreground"
              : cn(statusFill.destructive, "text-destructive"),
          )}
          role="alert"
        >
          {failureSaid(error)}
        </div>
      ) : null}
      {notice ? (
        <div
          className="border-border border-b bg-success/10 px-6 py-2 text-success text-sm"
          role="status"
        >
          {notice}
        </div>
      ) : null}

      <div
        className={cn(
          "grid grid-cols-1 gap-4 lg:grid-cols-2",
          !redesign && "min-h-0 flex-1 overflow-auto px-6 py-4",
        )}
      >
        <div className="space-y-3">
          <div className="grid gap-2 md:grid-cols-2">
            <TextField
              label="Name"
              onChange={set("slug")}
              placeholder="refund_card"
              value={draft.slug}
            />
            <TextField
              label="Title"
              onChange={set("title")}
              placeholder="Refund card"
              value={draft.title}
            />
          </div>
          <TextField
            label="What the model is told about it"
            onChange={set("description")}
            placeholder="Show a refund with its amount, reason and status."
            value={draft.description}
          />
          <CodeField label="HTML" onChange={set("html")} value={draft.html} />
          <CodeField label="CSS" onChange={set("css")} value={draft.css} />
          <CodeField
            label="JavaScript"
            onChange={set("jsFunctions")}
            value={draft.jsFunctions}
          />
          <CodeField
            error={
              !validation.ok ? validation.fields.argumentSchema : undefined
            }
            label="Arguments (JSON Schema)"
            onChange={set("argumentSchema")}
            value={draft.argumentSchema}
          />
          <CodeField
            error={
              !validation.ok ? validation.fields.sampleArguments : undefined
            }
            label="Sample arguments"
            onChange={set("sampleArguments")}
            value={draft.sampleArguments}
          />
        </div>

        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <div className="mb-2 text-sm font-medium">Preview</div>
            {sample === null ? (
              <p className="text-sm text-destructive">
                {validation.ok
                  ? "The sample arguments aren't available."
                  : (validation.fields.sampleArguments ??
                    "Fix the JSON fields before previewing.")}
              </p>
            ) : (
              <SandboxedFrame
                content={{
                  css: draft.css,
                  cssComplete: true,
                  html: [draft.html],
                  htmlComplete: true,
                  // Provide sample args in the same sandbox evaluation as the component code.
                  jsFunctions: `window.__args = ${JSON.stringify(sample)};\n${draft.jsFunctions}`,
                  jsFunctionsComplete: true,
                  generating: false,
                }}
                key={`${draft.html}${draft.css}${draft.jsFunctions}${draft.sampleArguments}`}
              />
            )}
          </div>

          <div className="rounded-lg border border-border bg-card">
            <div className="border-border border-b px-4 py-2 font-medium text-sm">
              Saved here
            </div>
            {/* "Nothing saved yet" only once the list has said so: a list that couldn't be read says why. */}
            {saved.isPending ? (
              <NotReadYet
                className="px-4 py-3"
                loading="Loading the saved components"
                read={saved}
                said="Couldn't load the saved components. Try again in a moment."
              />
            ) : saved.error ? (
              <p className="px-4 py-3 text-destructive text-sm" role="alert">
                {loadFailure(
                  saved.error,
                  "Couldn't load the saved components. Try again in a moment.",
                )}
              </p>
            ) : (components ?? []).length === 0 ? (
              <p className="px-4 py-3 text-muted-foreground text-sm">
                Nothing saved yet. Save a draft to see it here.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {(components ?? []).map((component) => (
                  <li
                    className="flex items-center justify-between px-4 py-2 text-sm"
                    key={component.name}
                  >
                    <div>
                      <div className="font-mono text-xs">{component.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {component.published
                          ? `published, revision ${component.revision}`
                          : "draft only, no Bot can draw it"}
                        {component.hasUnpublishedChanges
                          ? " · edited since publishing"
                          : ""}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        onClick={() => load(component)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Open
                      </Button>
                      <Button
                        onClick={() => setDeleting(component.name)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Delete
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="border-border border-t px-4 py-2 text-muted-foreground text-xs">
              Publishing makes it available to every Bot. Turn it off for one
              Bot on the UI components page.
            </p>
          </div>
        </div>
      </div>

      {/*
       * Deleting was a bare button on a row of one-line entries, and it does not come back. The
       * dialog names the component, so what is agreed to says which one it removes.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        open={deleting !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleting}?</DialogTitle>
            <DialogDescription>
              It's removed from this organization, and no Bot can draw it. You
              can't undo this.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setDeleting(null)} size="sm" variant="ghost">
              Cancel
            </Button>
            <Button
              onClick={() => {
                const name = deleting;
                setDeleting(null);
                if (name) {
                  setError(null);
                  removeComponent.mutate(name);
                }
              }}
              size="sm"
              variant="destructive"
            >
              Delete it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  // Share Settings’ Back, title and focus while keeping the editor and live
  // preview side by side. The full width keeps the preview above the fold.
  if (redesign)
    return (
      <PageShell
        action={action}
        backButton={BACK}
        description={description}
        title={title}
        width="full"
      >
        {editor}
      </PageShell>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-start justify-between gap-4 border-border border-b px-6 py-4">
        <div className="min-w-0">
          <div className="-ml-2 flex items-center gap-1">
            <SidebarToggle className="shrink-0" />
            <EditorBack />
          </div>
          <h1 className="mt-2 font-semibold text-2xl tracking-tight">
            {title}
          </h1>
          <p className="mt-1 max-w-prose text-pretty text-muted-foreground text-sm leading-relaxed">
            {description}
          </p>
        </div>
        {action}
      </header>
      {editor}
    </div>
  );
}

function EditorBack() {
  const back = usePageBack(BACK);
  return back ? <PageBackLink back={back} /> : null;
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  /*
   * An explicit `htmlFor`, not a wrapping label. The label used to wrap a bare `<input>`; now that
   * the control is a component the association has to be written down rather than implied by
   * nesting, or it exists for sighted people only.
   */
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        value={value}
      />
    </Field>
  );
}

function CodeField({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const id = useId();
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={Boolean(error)}
        className="h-32 font-mono text-xs"
        id={id}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        value={value}
      />
      {error ? (
        <FieldDescription className="text-destructive" id={`${id}-error`}>
          {error}
        </FieldDescription>
      ) : null}
    </Field>
  );
}
