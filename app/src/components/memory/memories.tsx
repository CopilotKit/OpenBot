import { IconBrain, IconPlus, IconRobot, IconUser } from "@/components/icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useId, useState } from "react";
import {
  PageAddButton,
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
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
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  createMemoryMutationOptions,
  deleteMemoryMutationOptions,
  type MemoryRecord,
  type MemorySource,
  memoriesQueryOptions,
  memorySourcesQueryOptions,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { queryClient } from "@/query-client";
import { failureSaid } from "@/lib/load-failure";

/**
 * A fact the person tells their Bots directly. It reaches every one of them.
 *
 * The page's one primary verb, so it is a button for `PageShell`'s `action` that opens a dialog,
 * rather than a form standing above the list somebody came to read.
 */
export function RememberFact({
  variant = "page",
}: {
  /** `page` for `PageShell`'s `action`; a skin that draws its own header passes `ghost`. */
  variant?: "page" | "ghost";
} = {}) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const formId = useId();
  const remember = useMutation(createMemoryMutationOptions(queryClient));
  // Opening starts clean: no draft or failure left from an earlier attempt.
  const start = () => {
    setContent("");
    remember.reset();
    setOpen(true);
  };
  return (
    <>
      {variant === "page" ? (
        <PageAddButton onClick={start}>Add fact</PageAddButton>
      ) : (
        <Button onClick={start} size="sm" variant="ghost">
          <IconPlus />
          Add fact
        </Button>
      )}
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add fact</DialogTitle>
            <DialogDescription>All your Bots will know it.</DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              id={formId}
              onSubmit={(event) => {
                event.preventDefault();
                remember.mutate(content, {
                  onSuccess: () => {
                    setContent("");
                    setOpen(false);
                  },
                });
              }}
            >
              <Field>
                <FieldLabel htmlFor={`${formId}-content`}>
                  Something you want your Bots to know
                </FieldLabel>
                <Textarea
                  id={`${formId}-content`}
                  required
                  maxLength={6000}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="I prefer meetings in the morning."
                />
              </Field>
            </form>
            {remember.error ? (
              <p role="alert" className="text-destructive text-sm">
                {failureSaid(remember.error)}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={() => setOpen(false)} size="sm" variant="outline">
              Cancel
            </Button>
            <Button
              disabled={remember.isPending || !content.trim()}
              form={formId}
              size="sm"
              type="submit"
            >
              Remember
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Everything the person's Bots remember about them, with who formed each memory. `action` and
 * `description` belong to the section, since the page heading above it is the whole Plugins screen.
 */
export function MemoryList({
  action,
  description,
}: {
  action?: ReactNode;
  description?: ReactNode;
} = {}) {
  const memories = useQuery(memoriesQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  // Which Bot's source read in each imported memory, and so where that source is turned off.
  const sources = useQuery(memorySourcesQueryOptions());
  const botName = (id: string | null) =>
    agents.data?.find((agent) => agent.id === id)?.name ?? "your Bot";
  return (
    // One section, so no title: the page title already names it.
    <PageSection action={action} description={description}>
      {memories.isPending ? null : memories.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(memories.error)}
        </p>
      ) : memories.data.length ? (
        <PageRows>
          {memories.data.map((memory, index) => {
            const source = memory.sourceId
              ? sources.data?.find((entry) => entry.id === memory.sourceId)
              : undefined;
            return (
              <Fragment key={memory.id}>
                {index > 0 ? <Separator /> : null}
                <MemoryRow
                  botName={botName(source?.botId ?? memory.formedByBotId)}
                  memory={memory}
                  source={source}
                />
              </Fragment>
            );
          })}
        </PageRows>
      ) : (
        <PageEmpty icon={IconBrain} title="No memories yet" />
      )}
    </PageSection>
  );
}

/**
 * The day a fact was read, in the person's locale: "Nov 13", with the year when it is not this
 * year. Null for a date that doesn't parse, so the line leaves it out.
 */
function dayOf(iso: string, now: Date = new Date()): string | null {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return null;
  return when.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** "Needs review", as a label: the fact waits on the person, so it is drawn in `warning`. */
function NeedsReview() {
  return (
    <span className="ml-1.5 inline-flex items-center rounded-md bg-warning/10 px-1.5 py-0.5 font-medium text-warning text-xs">
      Needs review
    </span>
  );
}

/**
 * One memory: the fact itself, then where it came from. Whether Bots use it is a switch; editing
 * its words opens a dialog, and confirming or forgetting it are the buttons beneath.
 */
function MemoryRow({
  memory,
  botName,
  source,
}: {
  memory: MemoryRecord;
  botName: string;
  /** The memory source that read it in, for an imported memory whose source is listed. */
  source?: MemorySource;
}) {
  const [editing, setEditing] = useState(false);
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  const forget = useMutation(deleteMemoryMutationOptions(queryClient));
  const update = (input: {
    content?: string;
    enabled?: boolean;
    reviewState?: "confirmed";
  }) => save.mutate({ id: memory.id, input });
  // Intelligence keeps only the words of a memory it holds for this person, so it can be edited or
  // forgotten here but not paused or reviewed.
  const heldByIntelligence = memory.formedBy === "intelligence";
  const status = heldByIntelligence
    ? "Kept in the backend"
    : !memory.enabled
      ? "Turned off"
      : memory.formedBy === "bot"
        ? `Formed by ${botName}`
        : memory.reviewState === "unreviewed"
          ? "Imported"
          : "Reviewed";
  // A label of its own, not words at the end of the line: it waits on the person.
  const needsReview =
    !heldByIntelligence &&
    memory.enabled &&
    memory.reviewState === "unreviewed";
  const formedByBot = memory.formedBy === "bot";
  const readDay = memory.observedAt ? dayOf(memory.observedAt) : null;
  const imported = memory.formedBy === "import";
  // The record an imported memory came from. The source it was read in by is said on the line below.
  const sourceName = source?.title ?? memory.sourceApp;
  const provenance =
    imported && sourceName && memory.provenance.startsWith(`${sourceName}: `)
      ? memory.provenance.slice(sourceName.length + 2)
      : memory.provenance;
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        {memory.formedBy === "bot" ? <IconRobot /> : <IconUser />}
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="line-clamp-none whitespace-pre-wrap">
          {memory.content}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {/*
           * A Bot's memory says where it read the fact in words: the app, linked to the record,
           * and the day. The server's provenance for it is the raw address and timestamp, so it
           * is not shown.
           */}
          {formedByBot ? (
            <>
              From{" "}
              {memory.sourceLink ? (
                <a href={memory.sourceLink} target="_blank" rel="noreferrer">
                  {memory.sourceApp ?? "the record"}
                </a>
              ) : (
                (memory.sourceApp ?? "a conversation")
              )}
              {readDay ? ` · ${readDay}` : ""}
            </>
          ) : (
            provenance
          )}{" "}
          · {status}
          {needsReview ? <NeedsReview /> : null}
        </ItemDescription>
        {imported && (
          <ItemDescription className="line-clamp-none">
            {source
              ? `Read in by ${botName} from ${source.title}`
              : `Read in from ${memory.sourceApp ?? "an app"}`}
            {memory.sourceLink && (
              <>
                {" · "}
                <a href={memory.sourceLink} target="_blank" rel="noreferrer">
                  Open record
                </a>
              </>
            )}
            {source && (
              <>
                {" · "}
                <Link
                  params={{ agentId: source.botId }}
                  to="/bots/$agentId/memory"
                >
                  Turn off or remove this source
                </Link>
              </>
            )}
          </ItemDescription>
        )}
        {/* A set, so it wraps onto its own line rather than crowding the fact. */}
        <ItemFooter>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                save.reset();
                setEditing(true);
              }}
              size="sm"
              variant="outline"
            >
              Edit
            </Button>
            {memory.reviewState === "unreviewed" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => update({ reviewState: "confirmed" })}
              >
                Confirm
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={forget.isPending}
              onClick={() => forget.mutate(memory.id)}
            >
              Forget
            </Button>
          </div>
        </ItemFooter>
        {!editing && (save.error || forget.error) && (
          <p role="alert" className="text-destructive text-sm">
            {failureSaid(save.error ?? forget.error)}
          </p>
        )}
      </ItemContent>
      {heldByIntelligence ? null : (
        <ItemActions>
          {/* Binary and immediate: Bots stop or start using it when switched. */}
          <Switch
            aria-label={`Use this memory: ${clip(memory.content)}`}
            checked={memory.enabled}
            disabled={save.isPending}
            onCheckedChange={(enabled) => update({ enabled })}
          />
        </ItemActions>
      )}
      {editing ? (
        <EditMemoryDialog
          memory={memory}
          onClose={() => setEditing(false)}
          onSave={(content) =>
            save.mutate(
              { id: memory.id, input: { content } },
              { onSuccess: () => setEditing(false) },
            )
          }
          error={failureSaid(save.error)}
          saving={save.isPending}
        />
      ) : null}
    </Item>
  );
}

/** A memory's words, cut short enough to name the switch beside them. */
function clip(content: string) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** The memory's words in a dialog. Saving rewrites them; the server records it as edited. */
function EditMemoryDialog({
  memory,
  saving,
  error,
  onSave,
  onClose,
}: {
  memory: MemoryRecord;
  saving: boolean;
  error: ReactNode;
  onSave: (content: string) => void;
  onClose: () => void;
}) {
  const [content, setContent] = useState(memory.content);
  const id = useId();
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit memory</DialogTitle>
          <DialogDescription>Change what your Bots remember.</DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <Field>
            <FieldLabel className="sr-only" htmlFor={id}>
              Memory
            </FieldLabel>
            <Textarea
              autoFocus
              id={id}
              maxLength={6000}
              onChange={(event) => setContent(event.target.value)}
              rows={5}
              value={content}
            />
          </Field>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={saving || !content.trim()}
            onClick={() => onSave(content)}
            size="sm"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
