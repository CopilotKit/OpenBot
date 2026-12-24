import { IconUser } from "@/components/icons";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { initialsOf } from "@/lib/organizations/words";
import { cn } from "@/lib/utils";

/**
 * A person's picture, or their initials on the tint the account row uses, or a person's mark for
 * somebody OpenBot knows neither a name nor an address for: how a member is drawn wherever people
 * are listed (an organization's members, the people offered to a team, who has an artifact open).
 *
 * A PICTURE THAT CAN'T LOAD IS THEIR INITIALS. The picture is the sign-in's (a CopilotKit, Google,
 * Microsoft or Okta address), and a page can fail to load it: the artifacts page's policy blocked
 * every one of them on OpenBot Cloud (16 Dec 2026), and an address can go stale when the person
 * changes their picture. The avatar primitive (ui/avatar.tsx, shadcn's on Base UI) draws the
 * fallback until the picture has loaded and in its place when it fails. It is asked for with no
 * referrer: Google's picture host refuses some requests by the page they come from, and the
 * person's picture host has no need to know which OpenBot page drew them.
 *
 * Hidden from screen readers, as an app's initial is (`AppInitial`): the name beside it says who it
 * is, and initials read out ahead of it made "ML Mara Lind" of every row. Where a face stands alone
 * (the facepile), its own wrapper names the person.
 */
export function PersonAvatar({
  person,
  className,
}: {
  person: { name: string | null; email: string; image: string | null };
  className?: string;
}) {
  const initials = initialsOf(person);
  return (
    <Avatar
      aria-hidden="true"
      className={cn("size-8 bg-muted-foreground/10", className)}
    >
      {person.image ? (
        <AvatarImage alt="" referrerPolicy="no-referrer" src={person.image} />
      ) : null}
      <AvatarFallback className="bg-transparent text-foreground/70 text-xs">
        {initials ? initials : <IconUser className="size-4" />}
      </AvatarFallback>
    </Avatar>
  );
}
