import type {
  Slide,
  SlideBlock,
  SlidesContent,
} from "@openbot/shared/artifacts/kinds";
import { type CSSProperties, type ReactNode, useRef } from "react";
import { cn } from "@/lib/utils";
import { SLIDE_HEIGHT, SLIDE_WIDTH } from "../contract";
import { fontsLoaded, nextPaint, useHeldWork } from "../readiness";
import { PrintBullets, PrintCallout, PrintMetric, PrintQuote } from "./blocks";
import { ChartSources, PrintChart } from "./chart";
import { HtmlBlock } from "./html";
import { PrintImage } from "./image";
import { PrintMarkdown } from "./markdown";
import { PrintTable } from "./table";

/**
 * A deck: every slide a 1280 x 720 section, one per printed page.
 *
 * THE LOOK. OpenBot's tokens and Figtree at presentation sizes: a large tight title, quiet
 * muted-foreground for what supports it, one accent in `primary`, and the gallery's charts, tables
 * and figures drawn big. Layouts follow Google Slides' predefined ones (title, section header, title
 * and body, two columns, big number, blank) plus image, chart, table and quote.
 *
 * A COLOURED SLIDE (`primary`, `inverse`) is the same tokens with the surface and its text swapped,
 * set on the slide only, so every component on it reads correctly without a dark mode.
 *
 * TOO MUCH ON A SLIDE is scaled down to fit, never cut off: once the fonts are in, a slide whose
 * content runs past its bottom edge is drawn smaller, down to 55%.
 */
export function PrintSlides({ content }: { content: SlidesContent }) {
  const numbers = content.slideNumbers ?? true;
  return (
    <div className="print-slides" data-print-page="slides">
      {content.slides.map((slide, index) => (
        <SlideView
          footer={index > 0 ? content.footer : undefined}
          index={index}
          key={slide.id ?? index}
          number={index > 0 && numbers ? index + 1 : undefined}
          slide={slide}
        />
      ))}
    </div>
  );
}

/** The surface a slide sits on, and what its text is drawn in, as tokens. */
const SURFACES: Record<
  NonNullable<Slide["background"]>,
  { className: string; swap?: [string, string] }
> = {
  default: { className: "bg-background" },
  muted: { className: "bg-muted" },
  primary: {
    className: "bg-primary",
    swap: ["var(--primary)", "var(--primary-foreground)"],
  },
  inverse: {
    className: "bg-foreground",
    swap: ["var(--foreground)", "var(--background)"],
  },
};

/**
 * Tokens for a coloured slide, set on the slide's content: its surface as the background and card,
 * its text as the foreground, and the quieter steps mixed from the two. The pair is read on the
 * section first (`--print-surface`), so the content can redefine `--primary` without a cycle.
 */
const ON_SURFACE = {
  "--background": "var(--print-surface)",
  "--card": "var(--print-surface)",
  "--popover": "var(--print-surface)",
  "--foreground": "var(--print-on-surface)",
  "--card-foreground": "var(--print-on-surface)",
  "--muted-foreground":
    "color-mix(in oklab, var(--print-on-surface) 72%, var(--print-surface))",
  "--muted":
    "color-mix(in oklab, var(--print-on-surface) 12%, var(--print-surface))",
  "--secondary":
    "color-mix(in oklab, var(--print-on-surface) 12%, var(--print-surface))",
  "--accent":
    "color-mix(in oklab, var(--print-on-surface) 12%, var(--print-surface))",
  "--border": "color-mix(in oklab, var(--print-on-surface) 24%, transparent)",
  "--primary": "var(--print-on-surface)",
  "--primary-foreground": "var(--print-surface)",
  // Good and bad keep their meaning, lifted toward the slide's text so they read on its surface.
  "--success":
    "color-mix(in oklab, var(--print-success) 55%, var(--print-on-surface))",
  "--warning":
    "color-mix(in oklab, var(--print-warning) 55%, var(--print-on-surface))",
  "--destructive":
    "color-mix(in oklab, var(--print-destructive) 55%, var(--print-on-surface))",
} as CSSProperties;

function SlideView({
  slide,
  index,
  footer,
  number,
}: {
  slide: Slide;
  index: number;
  footer?: string;
  number?: number;
}) {
  const surface = SURFACES[slide.background ?? "default"];
  return (
    <section
      className={cn("print-slide relative overflow-hidden", surface.className)}
      data-layout={slide.layout}
      data-print-slide={index}
      style={{
        width: SLIDE_WIDTH,
        height: SLIDE_HEIGHT,
        ...(surface.swap
          ? {
              "--print-surface": surface.swap[0],
              "--print-on-surface": surface.swap[1],
              "--print-success": "var(--success)",
              "--print-warning": "var(--warning)",
              "--print-destructive": "var(--destructive)",
            }
          : {}),
      }}
    >
      <div
        className="flex size-full flex-col text-foreground"
        style={surface.swap ? ON_SURFACE : undefined}
      >
        <Fitted>
          <Layout slide={slide} />
        </Fitted>
        {footer || number ? (
          <footer
            className="absolute inset-x-20 bottom-7 flex items-center justify-between gap-8 text-sm text-muted-foreground"
            // On an image slide the line sits under the words, never over the picture.
            style={
              slide.layout === "image"
                ? slide.imagePosition === "left"
                  ? { left: "calc(50% + 3.5rem)" }
                  : { right: "calc(50% + 3.5rem)" }
                : undefined
            }
          >
            <span className="truncate">{footer}</span>
            <span className="font-medium tabular-nums">{number}</span>
          </footer>
        ) : null}
      </div>
    </section>
  );
}

const FIT_FLOOR = 0.55;

/** The slide's content, drawn smaller when it runs past the slide's edge. */
function Fitted({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useHeldWork(async (alive) => {
    await fontsLoaded();
    await nextPaint();
    const element = box.current;
    if (!alive() || !element) return;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const overflow = element.scrollHeight / Math.max(element.clientHeight, 1);
      if (overflow <= 1.005) return;
      const current = Number(element.dataset.fit ?? 1);
      const scale = Math.max(current / overflow, FIT_FLOOR);
      element.dataset.fit = String(scale);
      element.style.transform = `scale(${scale})`;
      element.style.width = `${100 / scale}%`;
      element.style.height = `${100 / scale}%`;
      await nextPaint();
      if (scale === FIT_FLOOR) return;
    }
  }, "fit once the fonts are in");
  return (
    <div
      // shrink-0: once scaled it is laid out taller than the slide, and must not be squeezed back.
      className="flex size-full min-h-0 shrink-0 origin-top-left flex-col overflow-hidden"
      ref={box}
    >
      {children}
    </div>
  );
}

const PAD = "px-20 pt-16 pb-20";

type Split = {
  heading?: Extract<SlideBlock, { type: "title" }>;
  rest: SlideBlock[];
};

/** The slide's first title block is its heading; everything else is its body, in order. */
function split(blocks: SlideBlock[]): Split {
  const at = blocks.findIndex((block) => block.type === "title");
  if (at === -1) return { rest: blocks };
  return {
    heading: blocks[at] as Split["heading"],
    rest: blocks.filter((_, index) => index !== at),
  };
}

function Layout({ slide }: { slide: Slide }) {
  const { heading, rest } = split(slide.blocks);
  switch (slide.layout) {
    case "title":
      return (
        <div
          className={cn(
            "flex flex-1 flex-col items-center justify-center text-center",
            PAD,
          )}
        >
          <span
            aria-hidden="true"
            className="mb-10 h-1 w-16 rounded-full bg-primary"
          />
          {heading?.eyebrow ? <Eyebrow>{heading.eyebrow}</Eyebrow> : null}
          {heading ? (
            <h1 className="max-w-5xl text-7xl leading-none font-semibold tracking-tight text-balance">
              {heading.text}
            </h1>
          ) : null}
          {heading?.subtitle ? (
            <p className="mt-6 max-w-4xl text-3xl leading-snug text-balance text-muted-foreground">
              {heading.subtitle}
            </p>
          ) : null}
          {rest.length > 0 ? (
            <div className="mt-10 flex max-w-4xl flex-col items-center gap-6 text-muted-foreground">
              <Blocks blocks={rest} />
            </div>
          ) : null}
        </div>
      );
    case "section":
      return (
        <div className={cn("flex flex-1 flex-col justify-center", PAD)}>
          <span
            aria-hidden="true"
            className="mb-8 h-1 w-16 rounded-full bg-primary"
          />
          {heading?.eyebrow ? <Eyebrow>{heading.eyebrow}</Eyebrow> : null}
          {heading ? (
            <h2 className="max-w-5xl text-6xl leading-tight font-semibold tracking-tight text-balance">
              {heading.text}
            </h2>
          ) : null}
          {heading?.subtitle ? (
            <p className="mt-5 max-w-4xl text-2xl leading-snug text-muted-foreground">
              {heading.subtitle}
            </p>
          ) : null}
          {rest.length > 0 ? (
            <div className="mt-10 flex max-w-4xl flex-col gap-6">
              <Blocks blocks={rest} />
            </div>
          ) : null}
        </div>
      );
    case "two-column": {
      const tagged = rest.some((block) => block.column);
      const half = Math.ceil(rest.length / 2);
      const left = tagged
        ? rest.filter((block) => block.column !== "right")
        : rest.slice(0, half);
      const right = tagged
        ? rest.filter((block) => block.column === "right")
        : rest.slice(half);
      return (
        <div className={cn("flex flex-1 flex-col", PAD)}>
          <Heading heading={heading} />
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-16">
            <div className="flex min-h-0 flex-col gap-6">
              <Blocks blocks={left} />
            </div>
            <div className="flex min-h-0 flex-col gap-6">
              <Blocks blocks={right} />
            </div>
          </div>
        </div>
      );
    }
    case "image": {
      const image = rest.find((block) => block.type === "image");
      const words = rest.filter((block) => block !== image);
      const imageLeft = slide.imagePosition === "left";
      return (
        <div className="grid flex-1 grid-cols-2">
          <div
            className={cn(
              "flex min-h-0 flex-col justify-center py-16 pb-20",
              imageLeft ? "order-2 pr-20 pl-14" : "pr-14 pl-20",
            )}
          >
            <Heading heading={heading} />
            <div className="flex min-h-0 flex-col gap-6">
              <Blocks blocks={words} />
            </div>
          </div>
          <div
            className={cn(
              "relative min-h-0 bg-muted",
              imageLeft ? "order-1" : "",
            )}
          >
            {image?.type === "image" ? (
              <>
                <PrintImage
                  alt={image.alt}
                  className="absolute inset-0 rounded-none"
                  fill
                  fit={image.fit ?? "cover"}
                  src={image.src}
                />
                {image.caption ? (
                  <p className="absolute inset-x-0 bottom-0 bg-background/85 px-6 py-3 text-base text-muted-foreground">
                    {image.caption}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      );
    }
    case "quote":
      return (
        <div className={cn("flex flex-1 flex-col justify-center", PAD)}>
          <div className="max-w-5xl">
            {rest.map((block, index) =>
              block.type === "quote" ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: blocks are drawn in their given order
                <PrintQuote hero key={index} quote={block} size="slide" />
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: blocks are drawn in their given order
                <div className="mt-8" key={index}>
                  <BlockView block={block} />
                </div>
              ),
            )}
          </div>
        </div>
      );
    case "big-number": {
      const metrics = rest.filter((block) => block.type === "metric");
      const others = rest.filter((block) => block.type !== "metric");
      const hero = metrics.length <= 2;
      return (
        <div className={cn("flex flex-1 flex-col", PAD)}>
          <Heading heading={heading} />
          <div
            className="grid flex-1 content-center gap-12"
            style={{
              gridTemplateColumns: `repeat(${Math.max(metrics.length, 1)}, minmax(0, 1fr))`,
            }}
          >
            {metrics.map((block, index) =>
              block.type === "metric" ? (
                <PrintMetric
                  hero={hero}
                  // biome-ignore lint/suspicious/noArrayIndexKey: blocks are drawn in their given order
                  key={index}
                  metric={block}
                  size="slide"
                />
              ) : null,
            )}
          </div>
          {others.length > 0 ? (
            <div className="flex flex-col gap-6">
              <Blocks blocks={others} />
            </div>
          ) : null}
        </div>
      );
    }
    case "blank":
      return (
        <div className={cn("flex flex-1 flex-col gap-6", PAD)}>
          <Blocks blocks={slide.blocks} />
        </div>
      );
    default:
      // title-body, chart and table: a heading and the body under it.
      return (
        <div className={cn("flex flex-1 flex-col", PAD)}>
          <Heading heading={heading} />
          <div className="flex min-h-0 flex-1 flex-col gap-6">
            <Blocks blocks={rest} />
          </div>
        </div>
      );
  }
}

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="mb-4 text-lg font-medium tracking-widest text-muted-foreground uppercase">
      {children}
    </p>
  );
}

function Heading({ heading }: { heading?: Split["heading"] }) {
  if (!heading) return null;
  return (
    <header className="mb-10">
      {heading.eyebrow ? <Eyebrow>{heading.eyebrow}</Eyebrow> : null}
      <h2 className="text-5xl leading-tight font-semibold tracking-tight text-balance">
        {heading.text}
      </h2>
      {heading.subtitle ? (
        <p className="mt-3 text-2xl leading-snug text-muted-foreground">
          {heading.subtitle}
        </p>
      ) : null}
    </header>
  );
}

function Blocks({ blocks }: { blocks: SlideBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: blocks are drawn in their given order
        <BlockView block={block} key={index} />
      ))}
    </>
  );
}

const TEXT_SIZE = { sm: "text-lg", md: "text-2xl", lg: "text-3xl" } as const;

/** One block on a slide, at the slide's sizes. Charts, images and HTML take the room left. */
function BlockView({ block }: { block: SlideBlock }) {
  switch (block.type) {
    case "title":
      return (
        <div>
          {block.eyebrow ? <Eyebrow>{block.eyebrow}</Eyebrow> : null}
          <h3 className="text-3xl font-semibold tracking-tight">
            {block.text}
          </h3>
          {block.subtitle ? (
            <p className="mt-2 text-xl text-muted-foreground">
              {block.subtitle}
            </p>
          ) : null}
        </div>
      );
    case "text":
      return (
        <PrintMarkdown
          className={cn(
            "print-tight leading-snug",
            TEXT_SIZE[block.size ?? "md"],
          )}
        >
          {block.text}
        </PrintMarkdown>
      );
    case "bullets":
      return <PrintBullets items={block.items} ordered={block.ordered} />;
    case "image":
      return (
        <figure className="flex min-h-48 flex-1 flex-col">
          <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg">
            <PrintImage
              alt={block.alt}
              className="absolute inset-0"
              fill
              fit={block.fit ?? "contain"}
              src={block.src}
            />
          </div>
          {block.caption ? (
            <figcaption className="mt-3 text-base text-muted-foreground">
              {block.caption}
            </figcaption>
          ) : null}
        </figure>
      );
    case "chart":
      return (
        <figure className="flex min-h-56 flex-1 flex-col">
          {block.title ? (
            <figcaption className="mb-4">
              <p className="text-xl font-semibold">{block.title}</p>
              {block.caption ? (
                <p className="mt-1 text-lg text-muted-foreground">
                  {block.caption}
                </p>
              ) : null}
            </figcaption>
          ) : null}
          <div className="min-h-0 flex-1">
            <PrintChart data={block} size="slide" />
          </div>
          <ChartSources asOf={block.asOf} sources={block.sources} />
        </figure>
      );
    case "table":
      return (
        <PrintTable
          caption={block.caption}
          columns={block.columns}
          rows={block.rows}
          size="slide"
        />
      );
    case "quote":
      return <PrintQuote quote={block} size="slide" />;
    case "metric":
      return <PrintMetric metric={block} size="slide" />;
    case "callout":
      return <PrintCallout callout={block} size="slide" />;
    case "html":
      return <HtmlBlock className="min-h-0 shrink text-xl" html={block.html} />;
  }
}
