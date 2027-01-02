import { OVER_THE_PANEL } from "@/components/artifacts/viewer/over-the-panel";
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
import { organizationId } from "@/lib/api/request";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { ArtifactShareBody } from "./artifact-share-body";

/**
 * Who can open an artifact, in one dialog: the viewer's Share button opens it, and everything inside
 * it is the Share dialog's body (`ArtifactShareBody`): who it is open to and its link, the people and
 * teams it is shared with as Viewer or Editor, people who asked for access, and people outside the
 * organization invited by email. Every change takes effect at once, and removing somebody ends their
 * access straight away.
 */
export function ShareDialog({
  artifactId,
  title,
  open,
  onOpenChange,
}: {
  artifactId: string;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // The new design names the dialog, then the artifact under it, on its glass desk.
  const redesign = useRedesignDrawn();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className={redesign ? "artifact-desk artifact-share" : "max-w-lg"}
        overlayClassName={OVER_THE_PANEL}
      >
        {redesign ? (
          <DialogHeader>
            <DialogTitle>Share artifact</DialogTitle>
            <DialogDescription className="break-words">
              {title}
            </DialogDescription>
          </DialogHeader>
        ) : (
          <DialogHeader>
            {/* A long title wraps, like every other dialog's: cut short, it hid what was being shared. */}
            <DialogTitle className="break-words">Share “{title}”</DialogTitle>
            <DialogDescription>
              Choose who can open it and who can change it. Changes take effect
              at once.
            </DialogDescription>
          </DialogHeader>
        )}
        {open ? (
          <DialogBody className="mt-4 overflow-y-auto">
            <ArtifactShareBody
              artifactId={artifactId}
              organizationId={organizationId()}
            />
          </DialogBody>
        ) : null}
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" type="button">
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
