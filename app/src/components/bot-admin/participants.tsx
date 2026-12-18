import { IconBuilding, IconUsersGroup } from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { BotAdminParticipant } from "@/lib/bot-admin/queries";
import { cn } from "@/lib/utils";

/** How many are drawn before the rest are a count, as the prototype and the artifact facepile do. */
const MOST_FACES = 4;

/** What a participant is called on hover and to a screen reader: their name, and their role on it. */
export function participantName(participant: BotAdminParticipant): string {
  const role =
    participant.role === "owner"
      ? " (owner)"
      : participant.role === "bot_admin"
        ? " (Bot admin)"
        : "";
  const people =
    participant.type !== "user" && participant.members !== undefined
      ? `, ${participant.members} ${participant.members === 1 ? "person" : "people"}`
      : "";
  return `${participant.name}${role}${people}`;
}

/**
 * Who a Bot is shared with, as overlapping marks on Bot Admin home: people as circles (their
 * picture or initials, the owner's on the app's blue), a team or everyone in the organization
 * as a rounded square. Past four, a count. Each names its participant on hover.
 */
export function Participants({
  participants,
  className,
}: {
  participants: readonly BotAdminParticipant[];
  className?: string;
}) {
  if (participants.length === 0) return null;
  const shown = participants.slice(0, MOST_FACES);
  const rest = participants.slice(MOST_FACES);
  return (
    <ul
      aria-label={participants.map(participantName).join(", ")}
      className={cn("flex items-center", className)}
    >
      {shown.map((participant, index) => (
        <li
          className={cn("relative", index > 0 && "-ml-1.5")}
          key={`${participant.type}:${participant.id}`}
          style={{ zIndex: shown.length - index }}
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  aria-label={participantName(participant)}
                  data-participant={participant.role}
                  className={cn(
                    "block ring-2 ring-background",
                    participant.type === "user" ? "rounded-full" : "rounded-md",
                  )}
                  role="img"
                />
              }
            >
              <ParticipantMark participant={participant} />
            </TooltipTrigger>
            <TooltipContent>{participantName(participant)}</TooltipContent>
          </Tooltip>
        </li>
      ))}
      {rest.length > 0 ? (
        <li className="-ml-1.5 relative">
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  aria-label={`${rest.length} more: ${rest.map(participantName).join(", ")}`}
                  className="flex size-7 items-center justify-center rounded-full bg-muted font-medium text-foreground text-xs tabular-nums ring-2 ring-background"
                  role="img"
                />
              }
            >
              +{rest.length}
            </TooltipTrigger>
            <TooltipContent>
              {rest.map(participantName).join(", ")}
            </TooltipContent>
          </Tooltip>
        </li>
      ) : null}
    </ul>
  );
}

function ParticipantMark({
  participant,
}: {
  participant: BotAdminParticipant;
}) {
  /*
   * Every face is opaque, so the one it overlaps never shows through it (the person avatar's own
   * fill is a tint, drawn for a face standing alone). The owner on the app's blue, as the prototype
   * draws it, with white initials in light and dark; everybody else on the solid neutral
   * (muted-foreground, initials on the page's own color), which stands off the page in both themes
   * where muted, on light, all but vanished into it.
   */
  if (participant.type === "user")
    return (
      <PersonAvatar
        className={cn(
          "size-7",
          participant.role === "owner"
            ? "bg-chart-1 [&_[data-slot=avatar-fallback]]:text-white"
            : "bg-muted-foreground [&_[data-slot=avatar-fallback]]:text-background",
        )}
        person={{
          name: participant.name,
          email: "",
          image: participant.image ?? null,
        }}
      />
    );
  const Icon =
    participant.type === "organization" ? IconBuilding : IconUsersGroup;
  return (
    <span
      aria-hidden="true"
      className="flex size-7 items-center justify-center rounded-md bg-foreground text-background"
    >
      <Icon className="size-3.5" />
    </span>
  );
}
