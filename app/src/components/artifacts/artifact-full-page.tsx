import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type Ref, useEffect, useRef } from "react";
import { IconChevronLeft } from "@/components/icons";
import { NoAccessState } from "@/components/layout/frame-state";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { artifactQueryOptions } from "@/lib/artifacts/queries";
import { artifactAccessRefused } from "@/lib/artifacts/refusal";
import { useRedesign } from "@/lib/deployment/queries";
import {
  ArtifactViewer,
  type ArtifactViewerProps,
} from "./viewer/artifact-viewer";

const BACK_LABEL = "Back to Artifacts";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /**
     * Set by the panel's Open full screen: the artifact's own page was opened from the conversation
     * beside it, so its Back goes back there.
     */
    artifactFromConversation?: boolean;
  }
}

/** Escape closes the artifact, as the sheet it replaces did, unless something else takes it. */
function escapeIsOurs(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
    return false;
  const target = event.target instanceof Element ? event.target : null;
  // A field keeps Escape: half a comment is not thrown away with the artifact.
  if (target?.closest("input, textarea, select, [contenteditable=true]"))
    return false;
  // A menu, a select or a dialog over the viewer closes first, on its own Escape.
  return !document.querySelector(
    "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]",
  );
}

/**
 * An artifact, opened full page in the app's main pane, edge to edge: the viewer with one header
 * row, which starts with the sidebar's toggle (when the sidebar is hidden) and the way back to the
 * Artifacts page. The sidebar stays where it is, so the person can go anywhere else from here too.
 *
 * Drawn over the Artifacts page when a tile opens it (`?artifact=<id>`), and on its own address
 * (`/artifacts/<id>`).
 *
 * `onBack` is for a page that goes back in the history: the Artifacts page, so the list comes back
 * as it was left, or the conversation it was opened from. Without it, Back is a link to the
 * Artifacts page. Escape is Back too.
 */
export function ArtifactFullPage({
  onBack,
  backLabel = BACK_LABEL,
  focusBack = false,
  ...viewer
}: Omit<ArtifactViewerProps, "place" | "leading" | "fullScreen"> & {
  onBack?: () => void;
  /** What Back is called, to the eye and to a screen reader: where it goes. */
  backLabel?: string;
  /** Move focus to Back once drawn: the tile that opened it is behind the viewer now. */
  focusBack?: boolean;
}) {
  const back = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const redesign = useRedesign();
  // The viewer's own read (the same key): only whether the server refused it is looked at here.
  const read = useQuery({
    ...artifactQueryOptions(viewer.artifactId),
    enabled: redesign,
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!escapeIsOurs(event)) return;
      event.preventDefault();
      back.current?.click();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // The viewer draws its header once the artifact is read, so Back may come a moment later.
  useEffect(() => {
    if (!focusBack) return;
    let frame = 0;
    let tries = 0;
    const focus = () => {
      if (back.current) back.current.focus();
      else if (tries++ < 120) frame = requestAnimationFrame(focus);
    };
    focus();
    return () => cancelAnimationFrame(frame);
  }, [focusBack]);

  const backButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          onBack ? (
            <Button
              aria-label={backLabel}
              onClick={onBack}
              ref={back as Ref<HTMLButtonElement>}
              size="icon"
              variant="ghost"
            />
          ) : (
            <Button
              aria-label={backLabel}
              ref={back as Ref<HTMLButtonElement>}
              render={(props) => <Link {...props} to="/artifacts" />}
              size="icon"
              variant="ghost"
            />
          )
        }
      >
        <IconChevronLeft />
      </TooltipTrigger>
      <TooltipContent side="bottom">{backLabel}</TooltipContent>
    </Tooltip>
  );

  /*
   * In the new design, a file the server refused this person is the frame's denied state, in place
   * of the whole page, with Back (the viewer draws no header, and so no Back, over a read that failed).
   */
  if (redesign && artifactAccessRefused(read.error))
    return <NoAccessState thing="file" />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ArtifactViewer
        {...viewer}
        leading={
          <>
            <SidebarToggle />
            {backButton}
          </>
        }
        place="page"
      />
    </div>
  );
}
