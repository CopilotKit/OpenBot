import type { Slide, SlideBlock } from "@openbot/shared/artifacts/kinds";
import { type CSSProperties, createContext, useContext } from "react";
import { byPosition } from "@/components/gallery/positions";
import { IconArrowDown, IconArrowRight } from "@/components/icons";
import { cn } from "@/lib/utils";
import { ARTIFACT_ICON_GLYPHS } from "./artifact-icons";
import { HEADING_FONT } from "./theme";

/**
 * The designed layouts a slide can hold beside text: icon cards, steps, a comparison, rings and a
 * funnel, chips, and the visuals the title and section slides draw by themselves.
 *
 * WHY (16 Dec 2026, David). Claude's first deck for "OpenBot's marketing strategy" drew nine slides
 * of ten as something to look at; OpenBot's drew bullets, tables and bare colour blocks. Every piece
 * here is drawn from the app's own tokens (the deck's theme laid over them) and its own icon set, so
 * it reads as the deck's own and follows its colours in light and in dark.
 *
 * A card's quiet text and a filled card's ground are set as styles (`MUTED_TEXT`, `FILLED`), not
 * with the `text-muted-foreground` and `bg-primary` classes: a primary or inverse slide recolours
 * those two classes for what is written straight on its fill, and a card is a surface of its own on
 * top of it.
 */

type CardsBlock = Extract<SlideBlock, { type: "cards" }>;
type DiagramBlock = Extract<SlideBlock, { type: "diagram" }>;
type Ground = NonNullable<Slide["background"]>;

/** The fill a slide is drawn on, for a block that must stand out from it. */
export const SlideGroundContext = createContext<Ground>("default");

/** Whether a block sits in one column of a slide (two-column, beside an image) or across it. */
export const SlideColumnContext = createContext(false);

/** Quiet text on a card or beside a diagram, whatever the slide's fill (see above). */
const MUTED_TEXT: CSSProperties = { color: "var(--muted-foreground)" };
const CARD_SURFACE = "bg-card text-card-foreground ring-1 ring-border";

/**
 * The brand colour drawn as ink (an icon, an arrow, a stat, a label) rather than as a fill: the
 * theme's nearest shade of it that reads on the slide's surfaces (theme-colors.ts), else the brand
 * colour itself, which OpenBot's own scheme keeps readable.
 */
export const PRIMARY_INK = "var(--artifact-primary-ink, var(--primary))";
const INK_TEXT: CSSProperties = { color: PRIMARY_INK };
const ICON_TILE: CSSProperties = {
  backgroundColor: `color-mix(in oklab, ${PRIMARY_INK} 14%, transparent)`,
  color: PRIMARY_INK,
};

/** A filled, emphasised card: the lead colour, or ink on a slide that is the lead colour already. */
function filled(ground: Ground): CSSProperties {
  return ground === "primary"
    ? { backgroundColor: "var(--foreground)", color: "var(--background)" }
    : {
        backgroundColor: "var(--primary)",
        color: "var(--primary-foreground)",
      };
}

/**
 * The colour of a tag chip: each distinct tag on a block takes the next of the theme's series
 * colours, so "Builders" is one colour on every card it marks and "Buyers" another.
 */
function tagStyle(index: number): CSSProperties {
  const series = `var(--chart-${(index % 5) + 1})`;
  return {
    backgroundColor: `color-mix(in oklab, ${series} 16%, transparent)`,
    // Darkened towards the card's text, so a light series colour (a yellow) still reads on its tint.
    color: `color-mix(in oklab, ${series} 60%, var(--card-foreground))`,
  };
}

function Tag({
  text,
  index,
  onFill,
}: {
  text: string;
  index: number;
  onFill: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center rounded-full px-3 py-1 text-sm font-semibold",
        onFill && "bg-current/15",
      )}
      data-series={(index % 5) + 1}
      data-slot="card-tag"
      style={onFill ? undefined : tagStyle(index)}
    >
      {text}
    </span>
  );
}

function CardIcon({
  item,
  onFill,
  number,
}: {
  item: CardsBlock["items"][number];
  onFill: boolean;
  number?: number;
}) {
  const Glyph = item.icon ? ARTIFACT_ICON_GLYPHS[item.icon] : undefined;
  if (!Glyph && number === undefined) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-11 shrink-0 place-items-center rounded-xl",
        onFill && "bg-current/15",
      )}
      data-slot="card-icon"
      style={onFill ? undefined : ICON_TILE}
    >
      {Glyph ? (
        <Glyph className="size-6" />
      ) : (
        <span className="text-lg font-semibold tabular-nums">{number}</span>
      )}
    </span>
  );
}

function Card({
  item,
  tags,
  ground,
  number,
  raised = false,
  compact = false,
}: {
  item: CardsBlock["items"][number];
  tags: string[];
  ground: Ground;
  number?: number;
  raised?: boolean;
  /** One card under another in one column of a slide: the icon beside the words, to save height. */
  compact?: boolean;
}) {
  const isFilled = !!item.highlight;
  return (
    <div
      className={cn(
        "flex h-full min-w-0 rounded-2xl",
        compact
          ? "flex-row items-start gap-3.5 px-4 py-3.5"
          : "flex-col gap-3 p-5",
        !isFilled && CARD_SURFACE,
        raised && "shadow-xl",
      )}
      data-highlight={isFilled ? "" : undefined}
      data-slot="card"
      style={isFilled ? filled(ground) : undefined}
    >
      <CardIcon item={item} number={number} onFill={isFilled} />
      <div className={cn("min-w-0", compact && "flex flex-1 flex-col gap-2")}>
        <div className="min-w-0">
          <p
            className="text-xl leading-snug font-semibold text-balance"
            style={HEADING_FONT}
          >
            {item.title}
          </p>
          {item.text ? (
            <p
              className={cn(
                "mt-1.5 text-base leading-snug text-pretty",
                isFilled && "opacity-80",
              )}
              style={isFilled ? undefined : MUTED_TEXT}
            >
              {item.text}
            </p>
          ) : null}
        </div>
        {compact && item.tag ? (
          <Tag
            index={tags.indexOf(item.tag)}
            onFill={isFilled}
            text={item.tag}
          />
        ) : null}
      </div>
      {!compact && item.tag ? (
        <div className="mt-auto pt-1">
          <Tag
            index={tags.indexOf(item.tag)}
            onFill={isFilled}
            text={item.tag}
          />
        </div>
      ) : null}
    </div>
  );
}

/** How many cards go across: up to four, fewer in one column of a slide. */
function columnsFor(count: number, inColumn: boolean): number {
  if (inColumn) return count === 1 ? 1 : 2;
  if (count <= 4) return count;
  if (count <= 6) return 3;
  return 4;
}

/** How many go in a row of at most `size`, as even as they go: 5 as 3 and 2, 7 as 4 and 3. */
function perRow(count: number, size: number): number {
  return Math.ceil(count / Math.ceil(count / size));
}

/**
 * Cards: a grid of icon cards with tags, a process of numbered steps joined by arrows, or options
 * side by side with the recommended one raised. A list, so a screen reader hears how many there are
 * and reads each card whole.
 */
export function CardsView({ block }: { block: CardsBlock }) {
  const ground = useContext(SlideGroundContext);
  const inColumn = useContext(SlideColumnContext);
  const style = block.style ?? "grid";
  const tags = [
    ...new Set(block.items.flatMap((item) => (item.tag ? [item.tag] : []))),
  ];
  const items = byPosition(block.items);

  if (style === "steps") {
    // Up to four across, as even as they go (five as three and two), each after the first in its
    // row led by an arrow; in one column of a slide, one under another.
    const per = inColumn ? 1 : perRow(items.length, 4);
    const Arrow = inColumn ? IconArrowDown : IconArrowRight;
    return (
      <ol
        className={cn("my-auto grid min-w-0", inColumn ? "gap-1" : "gap-y-5")}
        data-block="cards"
        data-style="steps"
        style={{ gridTemplateColumns: `repeat(${per}, minmax(0, 1fr))` }}
      >
        {items.map(({ item, key }, index) => (
          <li
            className={cn(
              "flex min-w-0 items-center gap-3",
              inColumn && "flex-col gap-1",
            )}
            key={key}
          >
            <Arrow
              aria-hidden="true"
              className={cn(
                "size-7 shrink-0",
                index % per === 0 && (inColumn ? "hidden" : "invisible"),
              )}
              style={INK_TEXT}
            />
            <div className="h-full min-w-0 flex-1 self-stretch">
              <Card
                ground={ground}
                item={item}
                number={index + 1}
                tags={tags}
                compact={inColumn}
              />
            </div>
          </li>
        ))}
      </ol>
    );
  }

  if (style === "compare") {
    return (
      <ul
        className={cn(
          "my-auto grid min-w-0 items-stretch gap-6 py-4",
          inColumn && "gap-3",
        )}
        data-block="cards"
        data-style="compare"
        style={{
          gridTemplateColumns: `repeat(${inColumn ? 1 : items.length}, minmax(0, 1fr))`,
        }}
      >
        {items.map(({ item, key }) => (
          <li
            className={cn(
              "h-full min-w-0",
              item.highlight && !inColumn && "relative z-10 scale-[1.07]",
            )}
            key={key}
          >
            <Card
              ground={ground}
              item={item}
              raised={item.highlight}
              tags={tags}
              compact={inColumn}
            />
          </li>
        ))}
      </ul>
    );
  }

  const columns = columnsFor(items.length, inColumn);
  return (
    <ul
      className="my-auto grid min-w-0 gap-5"
      data-block="cards"
      data-style="grid"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {items.map(({ item, key }) => (
        <li className="min-w-0" key={key}>
          <Card ground={ground} item={item} tags={tags} />
        </li>
      ))}
    </ul>
  );
}

/** A stage's fill: the lead colour, a step lighter for each stage after the first. */
function stageFill(index: number, count: number): string {
  const share = 100 - Math.round((index / Math.max(count - 1, 1)) * 38);
  return `color-mix(in oklab, var(--primary) ${share}%, var(--background))`;
}

/** Concentric rings, the first item in the middle, each named, with what each means beside them. */
function Rings({
  block,
  inColumn,
}: {
  block: DiagramBlock;
  inColumn: boolean;
}) {
  const items = byPosition(block.items);
  const count = items.length;
  const size = inColumn ? 300 : 380;
  const inner = size * 0.3;
  const step = (size - inner) / Math.max(count - 1, 1);
  const diameter = (index: number) =>
    index === 0 ? inner : inner + step * index;
  return (
    <figure
      className={cn(
        "grid min-w-0 items-center gap-12",
        inColumn
          ? "grid-cols-1 justify-items-center gap-6"
          : "grid-cols-[auto_1fr]",
      )}
      data-block="diagram"
      data-style="rings"
    >
      <div
        aria-hidden="true"
        className="relative shrink-0"
        style={{ width: size, height: size }}
      >
        {[...items].reverse().map(({ item, key }, reversed) => {
          const index = count - 1 - reversed;
          const width = diameter(index);
          const outermost = index === count - 1 && count > 2;
          const label =
            (diameter(index) + (index > 0 ? diameter(index - 1) : 0)) / 4;
          return (
            <div
              className={cn(
                "absolute rounded-full",
                index === 0
                  ? "grid place-items-center"
                  : outermost
                    ? "border-2 border-dashed border-muted-foreground/50"
                    : "",
              )}
              key={key}
              style={{
                width,
                height: width,
                left: (size - width) / 2,
                top: (size - width) / 2,
                ...(index === 0
                  ? {
                      backgroundColor: "var(--primary)",
                      color: "var(--primary-foreground)",
                    }
                  : outermost
                    ? {}
                    : {
                        backgroundColor: `color-mix(in oklab, var(--primary) ${Math.max(10, 26 - index * 7)}%, var(--background))`,
                      }),
              }}
            >
              {index === 0 ? (
                <span className="px-3 text-center text-xl font-semibold leading-tight">
                  {item.label}
                </span>
              ) : (
                <span
                  className="absolute inset-x-0 text-center text-base font-semibold"
                  style={{ top: width / 2 - label - 12 }}
                >
                  {item.label}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <ul className="flex min-w-0 flex-col gap-6">
        {items.map(({ item, key }, index) => (
          <li className="min-w-0" key={key}>
            <p
              className="text-2xl font-semibold tracking-tight"
              style={
                index === 0 ? { ...HEADING_FONT, ...INK_TEXT } : HEADING_FONT
              }
            >
              {item.label}
            </p>
            {item.text ? (
              <p className="mt-1 text-lg leading-snug" style={MUTED_TEXT}>
                {item.text}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** A funnel: stages narrowing from the first, each named in its band, what it means beside it. */
function Funnel({
  block,
  inColumn,
}: {
  block: DiagramBlock;
  inColumn: boolean;
}) {
  const items = byPosition(block.items);
  const count = items.length;
  const explained = !inColumn && block.items.some((item) => item.text);
  return (
    <figure className="min-w-0" data-block="diagram" data-style="funnel">
      <ol className="flex min-w-0 flex-col gap-2">
        {items.map(({ item, key }, index) => {
          const width = 100 - (index / Math.max(count - 1, 1)) * 40;
          return (
            <li
              className={cn(
                "grid min-w-0 items-center gap-8",
                explained ? "grid-cols-[46%_1fr]" : "grid-cols-1",
              )}
              key={key}
            >
              <div className="flex justify-center">
                <div
                  className="flex min-h-14 items-center justify-center rounded-xl px-4 py-2 text-center text-lg leading-tight font-semibold text-balance text-primary-foreground"
                  style={{
                    width: `${width}%`,
                    backgroundColor: stageFill(index, count),
                  }}
                >
                  {item.label}
                </div>
              </div>
              {explained ? (
                <p className="text-lg leading-snug" style={MUTED_TEXT}>
                  {item.text}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

/** A simple diagram drawn from the theme's colours: concentric rings or a funnel. */
export function DiagramView({ block }: { block: DiagramBlock }) {
  const inColumn = useContext(SlideColumnContext);
  return block.style === "funnel" ? (
    <Funnel block={block} inColumn={inColumn} />
  ) : (
    <Rings block={block} inColumn={inColumn} />
  );
}

/** Short items as a row of rounded chips, such as the channels a plan uses. */
export function ChipsView({
  items,
}: {
  items: Extract<SlideBlock, { type: "bullets" }>["items"];
}) {
  const ground = useContext(SlideGroundContext);
  return (
    <ul
      className="flex min-w-0 flex-wrap gap-3"
      data-block="bullets"
      data-style="chips"
    >
      {byPosition(items).map(({ item, key }) => (
        <li
          className={cn(
            "rounded-full px-4 py-2 text-lg font-medium",
            ground === "muted"
              ? CARD_SURFACE
              : ground === "default"
                ? "bg-primary/10 text-foreground"
                : "bg-current/15",
          )}
          key={key}
        >
          {typeof item === "string" ? item : item.text}
        </li>
      ))}
    </ul>
  );
}

/**
 * The title slide's visual: a sphere in the deck's lead colour, lit from the top left, with a soft
 * glow, as Claude's first deck opens with its brand orb. Drawn from the theme, so every deck's title
 * slide has a visual of its own colours without a picture to find. Decoration only.
 */
export function TitleVisual() {
  const ground = useContext(SlideGroundContext);
  // On a slide that is the lead colour already, the sphere is lit from the colour's own foreground.
  const base =
    ground === "primary"
      ? "color-mix(in oklab, var(--primary-foreground) 30%, var(--primary))"
      : "var(--primary)";
  const second = "var(--chart-2, var(--primary))";
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 right-14 size-[340px] -translate-y-1/2"
      data-slot="slide-visual"
    >
      <div
        className="absolute inset-0 rounded-full"
        style={{
          background: [
            `radial-gradient(circle at 30% 26%, color-mix(in oklab, ${base} 30%, white) 0%, transparent 34%)`,
            `radial-gradient(circle at 74% 82%, color-mix(in oklab, ${second} 70%, transparent) 0%, transparent 46%)`,
            `radial-gradient(circle at 42% 38%, color-mix(in oklab, ${base} 82%, white) 0%, ${base} 52%, color-mix(in oklab, ${base} 62%, black) 100%)`,
          ].join(", "),
          boxShadow: `0 0 110px 10px color-mix(in oklab, ${base} 38%, transparent)`,
        }}
      />
    </div>
  );
}

/** A section slide's motif: arcs of thin rings off its top right corner. Decoration only. */
export function SectionMotif() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute -top-40 -right-40 size-[520px]"
      data-slot="slide-visual"
    >
      {[1, 0.78, 0.56, 0.34].map((scale) => (
        <div
          className="absolute rounded-full border-2 border-current opacity-15"
          key={scale}
          style={{
            inset: `${((1 - scale) / 2) * 100}%`,
          }}
        />
      ))}
    </div>
  );
}
