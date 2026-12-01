import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import type { OrganizationSummary } from "@/lib/organizations/queries";
import { initialsOf } from "@/lib/organizations/words";
import { cn } from "@/lib/utils";

/**
 * An organization's avatar in the account menu: its initials on the tint the person's own avatar
 * uses, in a rounded square so an organization never reads as a person. The person's own
 * organization ("Personal") is the person's own avatar, round, with their initials.
 *
 * The initials are paint only (`content` of a pseudo-element), so the row's text, and what assistive
 * technology reads, stays the organization's name alone.
 */
export function OrganizationAvatar({
  organization,
  className,
}: {
  organization: OrganizationSummary;
  className?: string;
}) {
  const { data: person } = useQuery(currentUserQueryOptions());
  const initials = organization.personal
    ? person
      ? initialsOf({ name: person.name ?? null, email: person.email })
      : ""
    : organizationInitials(organization.name);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-5 shrink-0 items-center justify-center bg-muted-foreground/10 font-semibold text-[10px] text-foreground/80 leading-none before:content-[attr(data-initials)]",
        organization.personal ? "rounded-full" : "rounded-[5px]",
        className,
      )}
      data-initials={initials}
      data-slot="organization-avatar"
    />
  );
}

/**
 * Up to two initials, one from each of the name's first two words. Whole characters, so a name that
 * starts with an emoji gives the emoji and not half of it.
 */
function organizationInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
    .join("");
}
