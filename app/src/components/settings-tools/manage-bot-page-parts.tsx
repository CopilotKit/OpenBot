import { IconArrowsExchange, IconCircleCheck } from "@/components/icons";
import {
  copyDate,
  copyLabel,
  RestoreStatus,
} from "@/components/manage/workspace-snapshots-section";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { CardLabel, CardRows } from "./admin-card-parts";
import type { HandedWork, RestoreRun, SavedCopies } from "./bot-tool-results";

/**
 * What `manage_bot` draws for a Bot's Activity and Computer pages: a task handed between two Bots,
 * as its row on Activity names it, and a computer's saved copies and its restore, as the Computer
 * page's Saved copies section lists them, in that section's own words (`copyLabel`, `RestoreStatus`).
 * Everything comes from the tool's answer, so it is the same live and after a reload.
 */

/** A task handed between two Bots, as its Activity row reads: what it was, and where it stands. */
export function HandedWorkRow({ work }: { work: HandedWork }) {
  const line = [
    "Delegated task",
    work.status,
    work.from && work.to ? `${work.from} handed it to ${work.to}` : null,
  ].filter(Boolean);
  return (
    <div>
      <CardLabel>Activity</CardLabel>
      <CardRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconArrowsExchange />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="block w-auto truncate" title={work.task}>
              {work.task}
            </ItemTitle>
            <ItemDescription>{line.join(" · ")}</ItemDescription>
          </ItemContent>
        </Item>
      </CardRows>
    </div>
  );
}

/** A computer's saved copies, newest first, as the Saved copies section lists them. */
export function SavedCopyRows({
  copies,
  restoredFrom,
}: {
  copies: SavedCopies["copies"];
  /** The copy a restore put it back to, marked. */
  restoredFrom?: string;
}) {
  return (
    <div>
      <CardLabel>Saved copies</CardLabel>
      <CardRows>
        {copies.map((copy, index) => (
          <div key={copy.id}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemContent className="min-w-0">
                <ItemTitle>{copyLabel(copy)}</ItemTitle>
                <ItemDescription>
                  {copy.kind === "before-restore"
                    ? "Saved just before a restore."
                    : "Saved automatically."}
                </ItemDescription>
              </ItemContent>
              {copy.id === restoredFrom ? (
                <ItemActions>
                  <IconCircleCheck
                    aria-label="Restored from this copy"
                    className="size-4 text-success"
                  />
                </ItemActions>
              ) : null}
            </Item>
          </div>
        ))}
      </CardRows>
    </div>
  );
}

/** saved_copies, done: the copies and the latest restore, or why there are none. */
export function SavedCopiesBody({ copies }: { copies: SavedCopies }) {
  if (!copies.available)
    return (
      <p className="text-muted-foreground text-sm">
        This OpenBot keeps no saved copies of computers.
      </p>
    );
  return (
    <div className="flex flex-col gap-3">
      {copies.restore ? (
        <RestoreStatus restore={copies.restore} snapshots={copies.copies} />
      ) : null}
      {copies.copies.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No saved copies yet. OpenBot saves the first one within a day.
        </p>
      ) : (
        <SavedCopyRows copies={copies.copies} />
      )}
      {copies.copies.length > 0 && !copies.canRestore ? (
        <p className="text-muted-foreground text-xs">
          Only an admin, or the person whose computer it is when they own the
          Bot, can restore it.
        </p>
      ) : null}
    </div>
  );
}

/** "Put back to Tuesday, December 9 at 3:00 AM", for a done card's caption. */
export function restoredCaption(restore: RestoreRun | null): string {
  if (!restore) return "Restore started.";
  const when = copyDate(restore.snapshotTakenAt);
  if (restore.state === "failed") return "The restore didn't finish.";
  return restore.state === "done"
    ? `Put back to ${when}.`
    : `Putting it back to ${when}.`;
}
