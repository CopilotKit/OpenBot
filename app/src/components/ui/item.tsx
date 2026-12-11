import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

function ItemGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      role="list"
      data-slot="item-group"
      className={cn(
        "group/item-group flex w-full flex-col gap-4 has-data-[size=sm]:gap-2.5 has-data-[size=xs]:gap-2",
        className,
      )}
      {...props}
    />
  );
}

function ItemSeparator({
  className,
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="item-separator"
      orientation="horizontal"
      className={cn("my-2", className)}
      {...props}
    />
  );
}

/*
 * A row that opens something, rendered as a link or a button, takes `muted` under the pointer, as the
 * design's card does; a row that only shows something doesn't. Keyboard focus is the button's solid
 * ring. A screen that draws its own hover on such a row names the same `[a,button]:hover:` so it
 * replaces this one: a plain `hover:` loses to it.
 *
 * `card` is a row that is a card of its own, as the design draws a list of settings: the card's fill
 * and hairline, 20px in from its edges, a 16px semibold title over a 12px description, and a 44px
 * tile for its icon. Every row in a `PageRows` list is one (`ItemListVariant`), so the rows of a list
 * are cards 8px apart. It goes beside shadcn's three, which keep their look.
 */
const itemVariants = cva(
  "group/item flex w-full flex-wrap items-center rounded-lg border text-sm transition-colors duration-100 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [a,button]:hover:bg-muted",
  {
    variants: {
      variant: {
        default: "border-transparent",
        outline: "border-border",
        muted: "border-transparent bg-muted/50",
        card: "border-border bg-card",
      },
      /*
       * Linear's settings row: 16px in from every edge and 12px between media, text and actions.
       * A title over a one-line description comes to 71px, a single line to 47px.
       */
      size: {
        default: "gap-3 px-4 py-3.5",
        sm: "gap-3 px-4 py-3.5",
        xs: "gap-2 px-2.5 py-2 in-data-[slot=dropdown-menu-content]:p-0",
      },
    },
    // A card is 20px in from its edges at any size: the design's settings row.
    compoundVariants: [{ variant: "card", className: "gap-3 p-5" }],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ItemVariant = NonNullable<VariantProps<typeof itemVariants>["variant"]>;

/**
 * The variant the rows under it take when they name none: `PageRows` gives `card`. A row inside a
 * row keeps its own look, so each `Item` hands its own rows nothing.
 */
const ItemListContext = React.createContext<ItemVariant | undefined>(undefined);

function ItemListVariant({
  children,
  variant,
}: {
  children: React.ReactNode;
  variant: ItemVariant;
}) {
  return (
    <ItemListContext.Provider value={variant}>
      {children}
    </ItemListContext.Provider>
  );
}

function Item({
  className,
  variant,
  size = "default",
  render,
  ...props
}: useRender.ComponentProps<"div"> & VariantProps<typeof itemVariants>) {
  const fromList = React.useContext(ItemListContext);
  const shown = variant ?? fromList ?? "default";
  const row = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(itemVariants({ variant: shown, size, className })),
      },
      props,
    ),
    render,
    state: {
      slot: "item",
      variant: shown,
      size,
    },
  });
  return fromList === undefined ? (
    row
  ) : (
    <ItemListContext.Provider value={undefined}>{row}</ItemListContext.Provider>
  );
}

const itemMediaVariants = cva(
  "flex shrink-0 items-center justify-center gap-2 group-has-data-[slot=item-description]/item:translate-y-0.5 group-has-data-[slot=item-description]/item:self-start group-data-[variant=card]/item:translate-y-0 group-data-[variant=card]/item:self-center [&_svg]:pointer-events-none",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        /*
         * A 32px tile behind a 16px glyph, so a column of rows reads as a column of marks. On a card
         * row it is the design's 44px tile of `secondary` behind a 20px glyph, with no ring: the fill
         * sets it apart from the card.
         */
        icon: "size-8 rounded-md bg-background text-muted-foreground ring-1 ring-border group-data-[size=xs]/item:size-6 [&_svg:not([class*='size-'])]:size-4 group-data-[variant=card]/item:size-11 group-data-[variant=card]/item:rounded-lg group-data-[variant=card]/item:bg-secondary group-data-[variant=card]/item:text-secondary-foreground group-data-[variant=card]/item:ring-0 group-data-[variant=card]/item:[&_svg:not([class*='size-'])]:size-5",
        image:
          "size-10 overflow-hidden rounded-md group-data-[size=sm]/item:size-8 group-data-[size=xs]/item:size-6 [&_img]:size-full [&_img]:object-cover",
        /*
         * The card row's tile anywhere: 44px of `secondary` behind a 20px glyph, for a page that is
         * about one thing and wears its mark beside its title (a template's page).
         */
        tile: "size-11 rounded-lg bg-secondary text-secondary-foreground [&_svg:not([class*='size-'])]:size-5",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function ItemMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof itemMediaVariants>) {
  return (
    <div
      data-slot="item-media"
      data-variant={variant}
      className={cn(itemMediaVariants({ variant, className }))}
      {...props}
    />
  );
}

function ItemContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-content"
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-0.5 group-data-[size=xs]/item:gap-0 group-data-[variant=card]/item:gap-2 [&+[data-slot=item-content]]:flex-none",
        className,
      )}
      {...props}
    />
  );
}

function ItemTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-title"
      className={cn(
        /*
         * `w-fit` alone sizes the title to its words, so a `truncate` name inside it never truncated:
         * it pushed the title past its column and under the row's controls. `max-w-full` holds it to
         * the column, where the name gives way.
         */
        "line-clamp-1 flex w-fit max-w-full items-center gap-2 text-sm leading-snug font-medium underline-offset-4",
        // A card's title is the design's: 16px semibold on a 24px line.
        "group-data-[variant=card]/item:text-base group-data-[variant=card]/item:leading-6 group-data-[variant=card]/item:font-semibold",
        className,
      )}
      {...props}
    />
  );
}

function ItemDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="item-description"
      className={cn(
        // The title's size, as in shadcn. The weight and the muted color tell the detail from the name.
        "line-clamp-2 text-left text-sm font-normal text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary",
        // Under a card's 16px title it is 12px, as the design draws it.
        "group-data-[variant=card]/item:text-xs",
        /*
         * A row with nothing to say under its name (a built-in Bot's Setup) takes no line for it: the
         * gap above an empty one lifted the name off the row's middle.
         */
        "empty:hidden",
        className,
      )}
      {...props}
    />
  );
}

function ItemActions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-actions"
      className={cn("flex items-center gap-2", className)}
      {...props}
    />
  );
}

function ItemHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-header"
      className={cn(
        "flex basis-full items-center justify-between gap-2",
        className,
      )}
      {...props}
    />
  );
}

function ItemFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-footer"
      className={cn(
        "flex basis-full items-center justify-between gap-2",
        className,
      )}
      {...props}
    />
  );
}

export {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemHeader,
  ItemListVariant,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
};
