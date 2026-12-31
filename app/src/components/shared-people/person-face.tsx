import { cn } from "@/lib/utils";

/**
 * A person, as the new design draws people in a shared conversation: up to two initials of the name
 * shown beside it, in a small round face. Bots are drawn with their orbs instead, so a person and a
 * Bot never look alike. Decorative: the name beside it says who it is.
 */
export function PersonFace({
  label,
  className,
}: {
  /** What the row calls them: their name, their address, or "You". */
  label: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("person-face", className)}
      data-slot="person-face"
    >
      {initialsOfLabel(label)}
    </span>
  );
}

/** The first letter of each of the first two words: "Ada Lovelace" is AL, "You" is Y. */
export function initialsOfLabel(label: string): string {
  return label
    .trim()
    .split(/\s+/)
    .map((word) => [...word][0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
