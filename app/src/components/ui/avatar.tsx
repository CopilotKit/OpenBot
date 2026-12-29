import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar";

import { cn } from "@/lib/utils";

/*
 * shadcn's Avatar, in its Base UI flavor (ui.shadcn.com/docs/components/avatar; Base UI's Avatar,
 * base-ui.com/react/components/avatar). A picture, and what stands in for it: Base UI loads the
 * picture before it draws it, and draws the fallback while it loads, when there is none, and when it
 * fails (a 404, a host the page's policy blocks, an address that expired). So a face that can't load
 * is the person's initials, never the browser's broken-image icon.
 *
 * Two edits, to the look: the corner is `rounded-full`, the step for round things; and the border
 * shadcn blends over the picture is left out, as OpenBot's avatars have none. Only the parts used are
 * here: add shadcn's `AvatarGroup` or `AvatarBadge` from its registry when a screen needs one.
 */
function Avatar({
  className,
  size = "default",
  ...props
}: AvatarPrimitive.Root.Props & {
  size?: "default" | "sm" | "lg";
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      className={cn(
        "group/avatar relative flex size-8 shrink-0 overflow-hidden rounded-full select-none data-[size=lg]:size-10 data-[size=sm]:size-6",
        className,
      )}
      {...props}
    />
  );
}

function AvatarImage({ className, ...props }: AvatarPrimitive.Image.Props) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn("aspect-square size-full object-cover", className)}
      {...props}
    />
  );
}

function AvatarFallback({
  className,
  ...props
}: AvatarPrimitive.Fallback.Props) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center rounded-full bg-muted text-muted-foreground text-sm group-data-[size=sm]/avatar:text-xs",
        className,
      )}
      {...props}
    />
  );
}

export { Avatar, AvatarFallback, AvatarImage };
