import { PersonAvatar } from "@/components/organizations/person-avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Viewer } from "@/lib/artifacts/presence/queries";
import { cn } from "@/lib/utils";
import { usePresence } from "./use-presence";

/** How many faces are drawn before the rest are a count. */
const MOST_FACES = 4;

/** What somebody is called in the stack. */
function viewerName(viewer: Viewer): string {
  const name = viewer.name?.trim() || "Someone";
  return viewer.isMe ? `${name} (you)` : name;
}

/**
 * Who else has the artifact open, as overlapping pictures in the viewer's header: the others first,
 * longest open first, then the person themselves; past four, a count. Each face names its person on
 * hover and to a screen reader.
 *
 * DRAWN ONLY WHEN SOMEBODY ELSE IS THERE. A stack of one face, the person's own, says nothing they
 * don't know, so nothing is drawn while they are alone, and nothing while the organization has
 * presence turned off.
 */
export function PresenceAvatars({
  viewers,
  className,
}: {
  viewers: Viewer[];
  className?: string;
}) {
  const others = viewers.filter((viewer) => !viewer.isMe);
  if (others.length === 0) return null;
  const ordered = [...others, ...viewers.filter((viewer) => viewer.isMe)];
  const shown = ordered.slice(0, MOST_FACES);
  const rest = ordered.slice(MOST_FACES);
  const label =
    others.length === 1
      ? `${viewerName(others[0] as Viewer)} has this open`
      : `${others.length} others have this open`;
  return (
    <ul aria-label={label} className={cn("flex items-center", className)}>
      {shown.map((viewer, index) => (
        <li
          className={cn("relative", index > 0 && "-ml-1.5")}
          key={viewer.personId}
          style={{ zIndex: shown.length - index }}
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  aria-label={viewerName(viewer)}
                  className="block rounded-full ring-2 ring-background"
                  role="img"
                />
              }
            >
              <PersonAvatar
                className="size-7"
                person={{ name: viewer.name, email: "", image: viewer.image }}
              />
            </TooltipTrigger>
            <TooltipContent>{viewerName(viewer)}</TooltipContent>
          </Tooltip>
        </li>
      ))}
      {rest.length > 0 ? (
        <li className="-ml-1.5 relative">
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  aria-label={`${rest.length} more: ${rest.map(viewerName).join(", ")}`}
                  className="flex size-7 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground text-xs ring-2 ring-background"
                  role="img"
                />
              }
            >
              +{rest.length}
            </TooltipTrigger>
            <TooltipContent>{rest.map(viewerName).join(", ")}</TooltipContent>
          </Tooltip>
        </li>
      ) : null}
    </ul>
  );
}

/** The stack for one artifact, saying the person has it open while it is drawn. */
export function ArtifactPresence({
  artifactId,
  className,
}: {
  artifactId: string;
  className?: string;
}) {
  const { viewers } = usePresence(artifactId);
  return <PresenceAvatars className={className} viewers={viewers} />;
}
