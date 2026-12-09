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
 * ASKED BEFORE A SERVER ADDED BY ITS ADDRESS IS TURNED OFF, because for one of those, off is removal
 * that can't be switched back: OpenBot keeps nothing of it to turn on again, its address included.
 *
 * An app from the catalogue or the directory comes back when its switch is turned on again. A server
 * added by its address did not, and its switch read as a choice of who it was for: on OpenBot Cloud
 * on 2026-12-09 an owner turned "On for everyone" off just after adding a server, to keep it to
 * himself, and it was deleted for everyone, twice, with nothing on Apps to say so. Claude keeps the
 * same line: disconnecting a connector keeps it, and removing one is its own step.
 */
export function RemoveAddedServerDialog({
  title,
  open,
  personal,
  pending,
  onCancel,
  onRemove,
}: {
  title: string;
  open: boolean;
  /** The personal edition's one person: no organization to name. */
  personal: boolean;
  pending: boolean;
  onCancel: () => void;
  onRemove: () => void;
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
            {personal ? `Remove ${title}?` : `Remove ${title} for everyone?`}
          </DialogTitle>
          <DialogDescription>
            {personal
              ? `It's taken out of OpenBot, with every Bot's access to its tools.`
              : `It's taken out of OpenBot for everyone in the organization, with every Bot's access to its tools.`}{" "}
            To use it again, add it again with Add custom MCP. You can't undo
            this.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onCancel} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={pending}
            onClick={onRemove}
            size="sm"
            variant="destructive"
          >
            {pending ? "Removing…" : "Remove it"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
