import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  askForMoreTimeMutationOptions,
  MORE_TIME_MESSAGE_MAX,
} from "@/lib/licence/mutations";
import { failureSaid } from "@/lib/load-failure";

/**
 * Asking OpenBot by CopilotKit for more time on the license, from the bar at the top or Admin's
 * License page: an optional message, then Send request. Once sent it says so and where the answer
 * comes. A refusal (asked too often, or it couldn't be sent) is the server's own sentence, with the
 * message kept so it can be sent again.
 */
export function AskForMoreTimeDialog({
  open,
  onOpenChange,
  onSent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSent: () => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        {/* Mounted with the dialog, so opening it again starts a new request. */}
        <Request onClose={() => onOpenChange(false)} onSent={onSent} />
      </DialogContent>
    </Dialog>
  );
}

function Request({
  onClose,
  onSent,
}: {
  onClose: () => void;
  onSent: () => void;
}) {
  const messageId = useId();
  const [message, setMessage] = useState("");
  const ask = useMutation(askForMoreTimeMutationOptions());
  const email = useQuery(currentUserQueryOptions()).data?.email;
  const answer = email ? `by email, at ${email}` : "by email";

  if (ask.isSuccess)
    return (
      <>
        <DialogHeader>
          <DialogTitle>Request sent</DialogTitle>
          <DialogDescription role="status">
            {`OpenBot by CopilotKit will answer you ${answer}. Your license stays as it is until you put in a new key.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button">
            Done
          </Button>
        </DialogFooter>
      </>
    );

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        // The bar's React tree holds this form's events too: the send is this form's alone.
        event.stopPropagation();
        if (!ask.isPending) ask.mutate(message, { onSuccess: onSent });
      }}
    >
      <DialogHeader>
        <DialogTitle>Ask for more time</DialogTitle>
        <DialogDescription>
          {`This sends your name and email address to OpenBot by CopilotKit, which answers you ${answer}.`}
        </DialogDescription>
      </DialogHeader>
      {/* Room at the edges for the field's focus ring, which a scrolling box would cut. */}
      <DialogBody className="-mx-1 mt-4 overflow-y-auto px-1 pb-1">
        <Field>
          <FieldLabel htmlFor={messageId}>Message (optional)</FieldLabel>
          <Textarea
            id={messageId}
            maxLength={MORE_TIME_MESSAGE_MAX}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="Say how much longer you need, and why."
            rows={4}
            value={message}
          />
        </Field>
        {ask.error ? (
          <p className="mt-3 text-destructive text-sm" role="alert">
            {failureSaid(ask.error)}
          </p>
        ) : null}
      </DialogBody>
      <DialogFooter className="mt-4">
        <Button onClick={onClose} size="sm" type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={ask.isPending} size="sm" type="submit">
          {ask.isPending ? "Sending…" : "Send request"}
        </Button>
      </DialogFooter>
    </form>
  );
}
