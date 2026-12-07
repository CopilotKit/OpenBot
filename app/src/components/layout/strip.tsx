import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import type { ReactNode } from "react";
import type { Icon } from "@/components/icons";
import { Sidebar } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { SLIDE_SPRING } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { SelectionNotch } from "./selection-notch";

/**
 * The sidebar's strip: one icon per section, in a narrow column beside the section's panel, each
 * section's name in a tooltip beside its icon. `header` sits at the top (the orb), `footer` at the
 * bottom (the account), the sections between them.
 *
 * A sidebar of its own (`collapsible="none"`) inside the app's sidebar, so hiding the panel shrinks
 * the app's sidebar down to this and nothing here moves. It is drawn on the sidebar's slab
 * (`sidebar`, the frame), with no surface of its own: the panel beside it is the surface.
 *
 * In OpenBot Desktop on macOS the window's close, minimise and zoom buttons sit over the sidebar's
 * top, about 21 to 37px down (`data-desktop-titlebar`, macOS only). The sidebar then has a row of
 * its own for them, 48px tall, across the strip and the panel: the strip starts below it, level with
 * the panel (`SectionPanel`), and the row moves the window (`data-desktop-drag`). Windows has its own
 * title bar, and a browser none, so neither has the row.
 */
export function Strip({
  header,
  children,
  footer,
  className,
}: {
  header?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  return (
    <Sidebar
      collapsible="none"
      data-slot="strip"
      data-desktop-drag=""
      className={cn(
        // `min-w-14`, the strip's own width, for a narrow window's sheet, which sits outside the
        // shell that sets `--sidebar-width-icon`: without it the strip shrank to its icons there.
        "w-(--sidebar-width-icon) min-w-14 shrink-0 items-center bg-transparent in-data-[desktop-titlebar=overlay]:pt-12",
        className,
      )}
    >
      {header ? (
        <div className="mt-1.5 flex h-10 shrink-0 items-center justify-center">
          {header}
        </div>
      ) : null}
      {/* `layoutScroll`: the open notch slides true even when the sections have scrolled. */}
      <motion.nav
        aria-label="Sections"
        className="no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto pt-3 pb-2"
        layoutScroll
      >
        {children}
      </motion.nav>
      {/* The strip's width, as the sections' list is, so what it holds can wrap to the strip. */}
      {footer ? (
        <div className="flex w-full shrink-0 flex-col items-center gap-1 pt-1 pb-4">
          {footer}
        </div>
      ) : null}
    </Sidebar>
  );
}

/**
 * The look of a round icon button on the strip that is not a section: the account at its foot. A
 * section's own look is `StripItem`'s, the same circle.
 */
export const stripItemClassName = cn(
  "relative flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-hidden ring-sidebar-ring transition-colors",
  "hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 data-popup-open:bg-sidebar-accent [&_svg]:size-4.5 [&_svg]:shrink-0",
);

/**
 * The look of one section on the strip: its icon in a circle that fills with the sidebar's accent
 * on hover, the whole of it, as the design draws it (Figma's item hover is the `sidebar-accent`).
 * The strip marks its open section with a notch, not a fill, so the circle says only where the
 * pointer is, and a row's half fill would read as nothing on the strip. Every section's icon is in
 * the text's color, as the design draws them; the open section's is filled where it has a filled
 * face (`openIcon`), and a notch marks the sidebar's edge beside it (`OpenNotch`). The button is as
 * wide as the strip, so the notch at the strip's edge is part of it.
 */
const stripSectionClassName = cn(
  "group/strip-item relative flex h-10 w-full shrink-0 items-center justify-center text-sidebar-foreground outline-hidden transition-colors",
);

/**
 * The notch at the strip's edge beside the open section. There is one, and it travels: when another
 * section opens, it slides from the last one to the new one (`layoutId`) on `SLIDE_SPRING`, the
 * same short glide however far apart the two are, and settles without a bounce. Where less motion
 * is asked for, it moves at once.
 */
function OpenNotch() {
  const still = useReducedMotion() ?? false;
  return (
    <motion.span
      aria-hidden="true"
      className="absolute -top-1.5 left-0 flex"
      data-slot="strip-open-notch"
      layoutId="strip-open-notch"
      transition={still ? { duration: 0 } : SLIDE_SPRING}
    >
      <SelectionNotch />
    </motion.span>
  );
}

/**
 * One section on the strip: its icon, with its name in a tooltip beside it and read out as the
 * button's name. A link when its section is a page (`render={<Link … />}`), a button otherwise. An
 * open section's link is the current page, and an open section's button is pressed.
 *
 * `openIcon` is the icon's filled face, drawn while the section is open; a section without one keeps
 * its outline. `end` is drawn on the icon's circle, top right: a count waiting on the person, a
 * recording's dot.
 * Its own words are read after the section's name. `tooltip` is what there is to say beyond the
 * name (a recording in progress), written under the name in the same tooltip.
 */
export function StripItem({
  label,
  icon: ItemIcon,
  openIcon: OpenIcon,
  active = false,
  end,
  tooltip,
  render,
  className,
  ...props
}: useRender.ComponentProps<"button"> &
  React.ComponentProps<"button"> & {
    label: string;
    icon: Icon;
    /** The icon's filled face, for the open section. */
    openIcon?: Icon;
    active?: boolean;
    end?: ReactNode;
    /** What the tooltip says under the name, when there is more to say (a recording in progress). */
    tooltip?: ReactNode;
  }) {
  const isButton = render === undefined;
  const Glyph = active && OpenIcon ? OpenIcon : ItemIcon;
  const item = useRender({
    defaultTagName: "button",
    render: <TooltipTrigger render={render} />,
    props: mergeProps<"button">(
      {
        className: cn(stripSectionClassName, className),
        "aria-current": !isButton && active ? "page" : undefined,
        "aria-pressed": isButton ? active : undefined,
        type: isButton ? "button" : undefined,
        children: (
          <>
            {active ? <OpenNotch /> : null}
            <span
              className="flex size-10 items-center justify-center rounded-full ring-sidebar-ring transition-colors group-hover/strip-item:bg-sidebar-accent group-focus-visible/strip-item:ring-2 [&_svg]:size-4.5 [&_svg]:shrink-0"
              data-slot="strip-icon"
            >
              <Glyph aria-hidden="true" />
            </span>
            <span className="sr-only" data-slot="strip-label">
              {label}
            </span>
            {/* After the name, so it is read after it, and drawn on the circle's top-right. */}
            {end ? (
              <span className="absolute top-0 right-[calc(50%-1.25rem)] flex">
                {end}
              </span>
            ) : null}
          </>
        ),
      },
      props,
    ),
    state: { slot: "strip-item", active },
  });
  return (
    <Tooltip>
      {item}
      <TooltipContent align="center" side="right" sideOffset={8}>
        {tooltip ? (
          <span className="grid min-w-0 *:break-words">
            <span>{label}</span>
            <span className="text-background/70">{tooltip}</span>
          </span>
        ) : (
          label
        )}
      </TooltipContent>
    </Tooltip>
  );
}
