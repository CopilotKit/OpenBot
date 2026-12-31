import { cn } from "@/lib/utils";

/**
 * A person's initials, as their face shows them: the first letter of each of the first two words, in
 * capitals, so an address ("lena.koch@…", someone who hasn't signed in yet) reads "L", not "l".
 */
export function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((word) => [...word][0] ?? "")
    .join("")
    .slice(0, 2)
    .toLocaleUpperCase();
}

/**
 * A person in the new design, where a Bot is its orb: a 25px circle of their initials on the hover
 * face, in 10px muted type at 550 (the design's `.personFace`). Decorative: the name beside it says
 * who it is.
 */
export function PersonFace({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-[25px] flex-none items-center justify-center rounded-full bg-accent text-10 font-[550] tracking-normal text-muted-foreground",
        className,
      )}
      data-slot="person-face"
    >
      {initialsOf(name)}
    </span>
  );
}
