import { useMutation } from "@tanstack/react-query";
import { type ComponentProps, type ReactNode, useId, useState } from "react";
import { type Icon, IconCheck, IconClock } from "@/components/icons";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { renameArtifactMutationOptions } from "@/lib/artifacts/mutations";
import type { Artifact, ArtifactVersion } from "@/lib/artifacts/queries";
import { authorName } from "@/lib/artifacts/words";
import { failureSaid } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";
import { OVER_THE_PANEL } from "./over-the-panel";

/**
 * THE NEW DESIGN'S PIECES OF AN ARTIFACT IN THE SIDE PANEL: its rows, its version history, renaming
 * it, and asking before an older version is restored. Drawn by the viewer in the panel while the new
 * design is on (`artifact-viewer.tsx`); their look is artifacts-panel.css.
 */

/**
 * A row in the panel: an icon, a title, and a line under it. A button, or whatever `render` makes it
 * (a menu's trigger).
 */
export function PanelRow({
  icon: RowIcon,
  title,
  sub,
  end,
  className,
  ...props
}: {
  icon: Icon;
  title: string;
  sub?: string | null;
  end?: ReactNode;
} & ComponentProps<"button">) {
  return (
    <button
      className={["artifact-row", className].filter(Boolean).join(" ")}
      type="button"
      {...props}
    >
      <RowIcon aria-hidden className="artifact-row-icon" />
      <span className="artifact-row-text">
        <b>{title}</b>
        {sub ? <em>{sub}</em> : null}
      </span>
      {end}
    </button>
  );
}

/** What a version says under its number: its note, a restore, or who made it and when. */
function versionLine(version: ArtifactVersion, me: string | undefined) {
  const who = `${authorName(version.author, me)} · ${relativeTime(version.createdAt)}`;
  if (version.note) return `${version.note} · ${who}`;
  if (version.restoredFrom)
    return `Restored version ${version.restoredFrom} · ${who}`;
  return who;
}

/**
 * Every version, newest first, the one on screen ticked: choosing one shows it. The current one says
 * so ("Version 3 · Current").
 */
export function VersionHistoryDialog({
  open,
  onOpenChange,
  versions,
  latest,
  shown,
  me,
  onShow,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  versions: readonly ArtifactVersion[] | undefined;
  latest: number;
  shown: number;
  me: string | undefined;
  /** Show a version; undefined follows the newest. */
  onShow: (version: number | undefined) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="artifact-desk"
        data-desk="menu"
        overlayClassName={OVER_THE_PANEL}
      >
        <DialogHeader>
          <DialogTitle>Version history</DialogTitle>
        </DialogHeader>
        <DialogBody className="artifact-desk-rows">
          {(versions ?? []).map((one) => (
            <PanelRow
              aria-current={one.number === shown || undefined}
              end={
                one.number === shown ? (
                  <IconCheck aria-hidden className="artifact-row-end" />
                ) : null
              }
              icon={IconClock}
              key={one.number}
              onClick={() => {
                onShow(one.number >= latest ? undefined : one.number);
                onOpenChange(false);
              }}
              sub={versionLine(one, me)}
              title={`Version ${one.number}${one.number === latest ? " · Current" : ""}`}
            />
          ))}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

/** Rename it: the title, and Save. Renaming makes no new version. */
export function RenameDialog({
  artifact,
  open,
  onOpenChange,
}: {
  artifact: Artifact;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [title, setTitle] = useState(artifact.title);
  const fieldId = useId();
  const rename = useMutation(renameArtifactMutationOptions(queryClient));
  const trimmed = title.trim();
  const save = () => {
    if (trimmed === "" || trimmed === artifact.title) {
      onOpenChange(false);
      return;
    }
    rename.mutate(
      { artifactId: artifact.id, title: trimmed },
      { onSuccess: () => onOpenChange(false) },
    );
  };
  return (
    <Dialog
      onOpenChange={(next) => {
        if (next) setTitle(artifact.title);
        else rename.reset();
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent
        className="artifact-desk"
        overlayClassName={OVER_THE_PANEL}
      >
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <DialogHeader>
            <DialogTitle>Edit artifact</DialogTitle>
          </DialogHeader>
          <div className="artifact-desk-field">
            <Label htmlFor={fieldId}>Title</Label>
            <Input
              aria-invalid={trimmed === "" || undefined}
              id={fieldId}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              required
              value={title}
            />
          </div>
          {rename.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(rename.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button disabled={trimmed === "" || rename.isPending} type="submit">
              {rename.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Before an older version is restored: restoring saves it as a new version, and nothing is lost. */
export function RestoreDialog({
  version,
  open,
  onOpenChange,
  onRestore,
  restoring,
}: {
  version: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRestore: () => void;
  restoring: boolean;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="artifact-desk"
        overlayClassName={OVER_THE_PANEL}
      >
        <DialogHeader>
          <DialogTitle>Restore version {version}?</DialogTitle>
          <DialogDescription>
            This saves a new version. You can still open every earlier version.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={restoring}
            onClick={() => {
              onRestore();
              onOpenChange(false);
            }}
            type="button"
          >
            {restoring ? "Restoring…" : "Restore"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
