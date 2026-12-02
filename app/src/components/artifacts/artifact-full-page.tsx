import { Link } from "@tanstack/react-router";
import { type Ref, useEffect, useRef } from "react";
import { IconChevronLeft } from "@/components/icons";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ArtifactViewer,
  type ArtifactViewerProps,
} from "./viewer/artifact-viewer";

const BACK_LABEL = "Back to Artifacts";

/**
 * An artifact, opened full page in the app's main pane, edge to edge: the viewer with one header
 * row, which starts with the sidebar's toggle (when the sidebar is hidden) and the way back to the
 * Artifacts page. The sidebar stays where it is, so the person can go anywhere else from here too.
 *
 * Drawn over the Artifacts page when a tile opens it (`?artifact=<id>`), and on its own address
 * (`/artifacts/<id>`).
 *
 * `onBack` is for the Artifacts page, which goes back in the history so the list comes back as it
 * was left. Without it, Back is a link to the Artifacts page.
 */
export function ArtifactFullPage({
  onBack,
  focusBack = false,
  ...viewer
}: Omit<ArtifactViewerProps, "place" | "leading" | "fullScreen"> & {
  onBack?: () => void;
  /** Move focus to Back once drawn: the tile that opened it is behind the viewer now. */
  focusBack?: boolean;
}) {
  const back = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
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
              aria-label={BACK_LABEL}
              onClick={onBack}
              ref={back as Ref<HTMLButtonElement>}
              size="icon"
              variant="ghost"
            />
          ) : (
            <Button
              aria-label={BACK_LABEL}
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
      <TooltipContent side="bottom">{BACK_LABEL}</TooltipContent>
    </Tooltip>
  );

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
