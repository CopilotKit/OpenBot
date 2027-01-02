import { useEffect, useId, useState } from "react";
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
import { failureSaid } from "@/lib/load-failure";
import {
  HAND_BACK_NOTE_MAX,
  handBackDetail,
  handBackSummary,
  handBackTitle,
  type Waiting,
} from "@/lib/main-chat/driver";
import { useHandBack } from "@/lib/main-chat/mutations";

/**
 * Hand a subthread the person took over back to its Bot, with what it should do next if they want to
 * say. The Bot reports back in the main chat.
 *
 * The design's hand-back dialog, named for the Bot AND the work first ("Hand back {work} to {Bot}?",
 * the orchestrator design's R60: the person sees which work goes back to whom before anything else),
 * what will happen (an approval still needs their decision, a question stays open, the computer stays
 * as it is, the draft stays here), and an optional instruction of up to 2000 characters. Handing back
 * leaves computer control and approvals alone: it decides nothing and gives no computer back. It can't
 * go ahead during a call, with messages still queued, a message still sending or a file still
 * uploading, and says which.
 */
export function HandBackDialog({
  conversationId,
  botName,
  work,
  waiting,
  computerStep = false,
  unsent = false,
  blocked,
  open,
  onOpenChange,
  onHandedBack,
}: {
  conversationId: string;
  botName: string;
  /**
   * The work going back: the job's own name, else the subthread's (`handBackWork`). Absent, empty or the Bot's own
   * name, the dialog names the Bot alone.
   */
  work?: string;
  waiting: Waiting;
  computerStep?: boolean;
  /** Something is typed in the message box and not sent. */
  unsent?: boolean;
  /** Why it can't go now, or null (`useHandBackBlockers`): said, and the button is off. */
  blocked: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After the server has the subthread back with the Bot: the caller announces it. */
  onHandedBack?: () => void;
}) {
  const formId = useId();
  const { handBack, pending, error, reset } = useHandBack(conversationId);
  const [note, setNote] = useState("");
  const detail = handBackDetail({ waiting, computerStep, unsent });

  useEffect(() => {
    if (open) {
      reset();
      setNote("");
    }
  }, [open, reset]);

  const submit = async () => {
    if (blocked || pending) return;
    try {
      await handBack(note);
    } catch {
      // Said below; staying open says "not done".
      return;
    }
    onOpenChange(false);
    onHandedBack?.();
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{handBackTitle(botName, work)}</DialogTitle>
          <DialogDescription>
            {handBackSummary(botName, detail)}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-note`}>
                Instructions (optional)
              </FieldLabel>
              <Textarea
                disabled={pending}
                id={`${formId}-note`}
                maxLength={HAND_BACK_NOTE_MAX}
                onChange={(event) => {
                  setNote(event.target.value);
                  reset();
                }}
                placeholder={`What should ${botName} do next?`}
                value={note}
              />
            </Field>
          </form>
          {blocked || error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {blocked ?? failureSaid(error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={pending || blocked !== null}
            form={formId}
            size="sm"
            type="submit"
          >
            Hand back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
