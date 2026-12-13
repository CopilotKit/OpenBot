import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * ASKED BEFORE AN APP'S SWITCH TURNS IT OFF, because off is deleteApp: every member's connection to
 * it ends, at the app too, and every Bot loses its tools. Turning it back on adds the app again with
 * none of that: each person connects it again and each Bot is given it again. So off is not undone by
 * on, and a switch must never do that without asking.
 *
 * The same class as the server added by its address that was deleted for everyone by its switch on
 * OpenBot Cloud on 9 Dec 2026 (that one now has Delete). Claude asks before an organization's
 * connector is removed, and keeps turning one off for a chat apart from removing it.
 */
export function TurnAppOffDialog({
  title,
  open,
  personal,
  pending,
  onCancel,
  onTurnOff,
}: {
  title: string;
  open: boolean;
  /** The personal edition's one person: no organization to name. */
  personal: boolean;
  pending: boolean;
  onCancel: () => void;
  onTurnOff: () => void;
}) {
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {personal
              ? `Turn ${title} off?`
              : `Turn ${title} off for everyone?`}
          </DialogTitle>
          <DialogDescription>
            {personal
              ? "Your connection to it ends, and your Bots lose its tools."
              : "Everyone's connection to it ends, and every Bot loses its tools."}{" "}
            Turning it back on doesn't bring those back:{" "}
            {personal
              ? "you connect it again and give it to your Bots again."
              : "each person connects it again, and each Bot is given it again."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-4">
          <Button onClick={onCancel} size="sm" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={pending}
            onClick={onTurnOff}
            size="sm"
            variant="destructive"
          >
            {pending ? "Turning off…" : "Turn it off"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
