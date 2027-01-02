import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Textarea } from "@/components/ui/textarea";
import { type Failure, failureSaid, loadFailure } from "@/lib/load-failure";
import {
  organizationInstructionsQueryOptions,
  useOrganizationInstructionsServed,
} from "@/lib/organization-instructions/queries";
import { saveInstructionsMutationOptions } from "@/lib/settings/mutations";
import {
  INSTRUCTIONS_LIMIT,
  instructionsQueryOptions,
} from "@/lib/settings/queries";
import { NotReadYet, valueUnknown } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * One box, applied to every coworker in every channel.
 *
 * WHAT IT IS FOR, said on the screen rather than left to be guessed. A coworker's role and this are
 * both durable instructions and a person meeting them for the first time has no reason to know which
 * belongs where, so the description draws the line the prompt draws: the role says what a coworker
 * is for, this says how the person wants things done. Without that sentence the obvious mistake is
 * to write a job description here and get it applied to every coworker at once.
 */
const DESCRIPTION =
  "Applies to every Bot in every conversation. A Bot's role says what it does. This says how you want it done, like your writing style.";

/**
 * The standing instructions as a row on General: what they say, cut to two lines, and a dialog to write them. A free
 * text is a summary and a dialog on these screens, so a long box does not take over the page.
 */
export function StandingInstructionsRow() {
  const stored = useQuery(instructionsQueryOptions());
  const [open, setOpen] = useState(false);
  const written = stored.data?.trim();
  return (
    <>
      <Item
        render={<button onClick={() => setOpen(true)} type="button" />}
        size="sm"
      >
        <ItemContent>
          <ItemTitle>Standing instructions</ItemTitle>
          <ItemDescription>
            {/* Offline or asked again is no answer either: never "None yet" before it is read. */}
            {stored.error || valueUnknown(stored)
              ? loadFailure(
                  stored.error ?? stored.failureReason,
                  "Couldn't load your instructions. Try again in a moment.",
                )
              : stored.isPending
                ? null
                : written ||
                  "None yet. Tell every Bot how you want things done."}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Standing instructions</DialogTitle>
            <DialogDescription>{DESCRIPTION}</DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 overflow-y-auto">
            <StandingInstructionsEditor />
            <FromYourOrganization />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * What the organization's admins tell every Bot, read-only, under the person's own box: every Bot
 * they talk to is told these first, and follows them where the two disagree, so the person can see
 * them. Only where the server keeps them, and only when there are some.
 */
function FromYourOrganization() {
  const served = useOrganizationInstructionsServed();
  const organization = useQuery({
    ...organizationInstructionsQueryOptions(),
    enabled: served,
  });
  const words = organization.data?.trim();
  if (!served || !words) return null;
  return (
    <section
      aria-labelledby="from-your-organization"
      className="mt-5 flex flex-col gap-1.5"
    >
      <h3 className="font-medium text-sm" id="from-your-organization">
        From your organization
      </h3>
      <p className="text-muted-foreground text-sm">
        Your admins give every Bot these instructions too. Where they disagree
        with yours, theirs come first.
      </p>
      <p className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">
        {words}
      </p>
    </section>
  );
}

/** The box itself, with its count and Save: in the row's dialog. */
function StandingInstructionsEditor() {
  const stored = useQuery(instructionsQueryOptions());
  const save = useMutation(saveInstructionsMutationOptions(queryClient));

  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [saved, setSaved] = useState(false);

  /*
   * The box holds the stored text until somebody types, and their typing after that.
   *
   * Null is "has not been edited", which is not the same as "is empty". Until they type, the box
   * follows the stored text as it is read again: copied into the draft once, it froze, and after
   * another tab saved newer instructions an untouched box still held the old ones, Save lit up, and
   * pressing it wrote the old text back (changed-fields.ts).
   */
  const text = draft ?? stored.data ?? "";
  const over = text.trim().length > INSTRUCTIONS_LIMIT;
  const unchanged = stored.data !== undefined && text === stored.data;

  const submit = () => {
    setProblem(null);
    setSaved(false);
    save.mutate(text, {
      onError: (thrown: Error) => setProblem(thrown),
      /*
       * The server trims, so the box settles to what was actually stored rather than what was sent:
       * the read it keeps, which the save just set. Unedited again, it follows what is stored.
       */
      onSuccess: () => {
        setDraft(null);
        setSaved(true);
      },
    });
  };

  return (
    <>
      {stored.isPending ? (
        <NotReadYet
          loading="Loading your instructions"
          read={stored}
          said="Couldn't load your instructions. Try again in a moment."
        />
      ) : stored.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(stored.error)}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <Textarea
            aria-label="Standing instructions"
            className="min-h-40"
            disabled={save.isPending}
            onChange={(event) => {
              setDraft(event.target.value);
              setSaved(false);
            }}
            placeholder="We are two people, not a team. Write in British English, and never call our product a platform."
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
              {text.trim().length} of {INSTRUCTIONS_LIMIT} characters
            </p>
            <div className="flex flex-row items-center gap-3">
              {/*
               * One line, and only the news. A save that worked says so until the next keystroke; a
               * refusal shows the server's own sentence, which names what was wrong with it.
               */}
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
    </>
  );
}
