import { slideBackground } from "@openbot/shared/artifacts/default-design";
import type {
  Slide,
  SlideBlock,
  SlidesContent,
  ThemeOverride,
} from "@openbot/shared/artifacts/kinds";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import useMeasure from "react-use-measure";
import { byPosition } from "@/components/gallery/positions";
import {
  IconChevronLeft,
  IconChevronRight,
  IconMaximize,
  IconMinimize,
  IconNotes,
  IconPresentation,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  artifactTheme,
  DefaultDesignContext,
  designAttribute,
  useInDefaultDesign,
} from "./designs";
import {
  PRIMARY_INK,
  SectionMotif,
  SlideColumnContext,
  SlideGroundContext,
  TitleVisual,
} from "./designed-blocks";
import { usePrintHold } from "./medium";
import { MetricFigure } from "./metric";
import {
  ImageView,
  QuoteView,
  SlideBlockView,
  SlideMarkdown,
  TitleView,
} from "./slide-blocks";
import { ArtifactThemeScope, useDarkMode } from "./theme";
import { fillScheme } from "./theme-colors";
import type { KindViewProps } from "./types";

/**
 * A 16:9 deck. Every slide is drawn at one size, 960 by 540, and scaled to the room it has, so it
 * looks the same in the narrow chat panel, full screen and in a PDF: only its size changes.
 */
export const SLIDE_WIDTH = 960;
export const SLIDE_HEIGHT = 540;

const BACKGROUND = {
  default: "bg-background text-foreground",
  muted: "bg-muted text-foreground",
  primary:
    "bg-primary text-primary-foreground [&_.text-muted-foreground]:text-primary-foreground/75 [&_.bg-primary]:bg-primary-foreground",
  inverse:
    "bg-foreground text-background [&_.text-muted-foreground]:text-background/70 [&_.bg-primary]:bg-background",
} as const;

function split(slide: Slide) {
  const titles = slide.blocks.filter(
    (block): block is Extract<SlideBlock, { type: "title" }> =>
      block.type === "title",
  );
  const rest = slide.blocks.filter((block) => block.type !== "title");
  return { title: titles[0], rest };
}

function Stack({
  blocks,
  chartHeight,
  className,
}: {
  blocks: SlideBlock[];
  chartHeight?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-col gap-6", className)}>
      {byPosition(blocks).map(({ item: block, key }) => (
        <SlideBlockView block={block} chartHeight={chartHeight} key={key} />
      ))}
    </div>
  );
}

/** One slide's content, laid out by its layout, at the slide's own size. */
function SlideLayoutView({ slide }: { slide: Slide }) {
  const { title, rest } = split(slide);
  const ground = useContext(SlideGroundContext);
  switch (slide.layout) {
    case "title":
      // The title beside a visual of the deck's own colours (TitleVisual), as Claude's first deck
      // opens. No accent stripe: Claude's slide guidance names "decorative color bars or accent
      // stripes" as what reads as AI-generated filler (anthropics/skills, skills/pptx/SKILL.md).
      return (
        <div className="relative h-full">
          <TitleVisual />
          <div className="relative flex h-full max-w-[560px] flex-col justify-center gap-8 pl-20">
            {title ? <TitleView block={title} size="hero" /> : null}
            <Stack blocks={rest} className="text-muted-foreground" />
          </div>
        </div>
      );
    case "section":
      return (
        <div className="relative h-full">
          <SectionMotif />
          <div className="relative flex h-full flex-col justify-end gap-6 px-20 pb-24">
            {title ? <TitleView block={title} size="hero" /> : null}
            <Stack blocks={rest} />
          </div>
        </div>
      );
    case "two-column": {
      const placed = rest.some((block) => block.column);
      const half = Math.ceil(rest.length / 2);
      const left = placed
        ? rest.filter((block) => block.column !== "right")
        : rest.slice(0, half);
      const right = placed
        ? rest.filter((block) => block.column === "right")
        : rest.slice(half);
      return (
        <div className="flex h-full flex-col gap-8 px-16 py-14">
          {title ? <TitleView block={title} /> : null}
          <SlideColumnContext.Provider value>
            <div className="grid min-h-0 flex-1 grid-cols-2 items-start gap-12">
              <Stack blocks={left} chartHeight={260} />
              <Stack blocks={right} chartHeight={260} />
            </div>
          </SlideColumnContext.Provider>
        </div>
      );
    }
    case "image": {
      const image = rest.find(
        (block): block is Extract<SlideBlock, { type: "image" }> =>
          block.type === "image",
      );
      const others = rest.filter((block) => block !== image);
      const text = (
        <div className="flex min-w-0 flex-col justify-center gap-6 px-14 py-14">
          {title ? <TitleView block={title} /> : null}
          <SlideColumnContext.Provider value>
            <Stack blocks={others} chartHeight={240} />
          </SlideColumnContext.Provider>
        </div>
      );
      const picture = image ? (
        <div className="min-h-0 overflow-hidden">
          <ImageView block={image} fill />
        </div>
      ) : (
        <div className="bg-muted" />
      );
      return (
        <div className="grid h-full grid-cols-2">
          {slide.imagePosition === "left" ? (
            <>
              {picture}
              {text}
            </>
          ) : (
            <>
              {text}
              {picture}
            </>
          )}
        </div>
      );
    }
    case "chart": {
      const chart = rest.filter((block) => block.type === "chart");
      const others = rest.filter((block) => block.type !== "chart");
      return (
        <div className="flex h-full flex-col gap-6 px-16 py-14">
          {title ? <TitleView block={title} /> : null}
          {/* Sized to leave room for its caption, legend and sources, and a takeaway under it. */}
          <Stack blocks={chart} chartHeight={others.length > 0 ? 170 : 220} />
          {others.length > 0 ? <Stack blocks={others} /> : null}
        </div>
      );
    }
    case "quote": {
      const quote = rest.find(
        (block): block is Extract<SlideBlock, { type: "quote" }> =>
          block.type === "quote",
      );
      return (
        <div className="flex h-full flex-col justify-center px-24">
          {title ? (
            <div className="mb-8">
              <TitleView block={title} />
            </div>
          ) : null}
          {quote ? <QuoteView block={quote} size="hero" /> : null}
          <Stack blocks={rest.filter((block) => block !== quote)} />
        </div>
      );
    }
    case "big-number": {
      const metrics = rest.filter(
        (block): block is Extract<SlideBlock, { type: "metric" }> =>
          block.type === "metric",
      );
      const others = rest.filter((block) => block.type !== "metric");
      const columns = Math.min(Math.max(metrics.length, 1), 4);
      return (
        <div className="flex h-full flex-col justify-center gap-12 px-16 py-14">
          {title ? <TitleView block={title} /> : null}
          <div
            className="grid gap-x-10 gap-y-8"
            style={{
              gridTemplateColumns: `repeat(${columns === 4 ? 2 : columns}, minmax(0, 1fr))`,
            }}
          >
            {/* Stat callouts: the figure large in the deck's lead colour, its label under it, as
                Claude's slide guidance has it ("big numbers 60-72pt with small labels below"). On a
                fill of the lead colour or ink, the figure takes the slide's own text colour. */}
            {byPosition(metrics).map(({ item: metric, key }) => (
              <MetricFigure
                key={key}
                metric={metric}
                size={metrics.length <= 2 ? "hero" : "stat"}
                valueColor={
                  ground === "default" || ground === "muted"
                    ? PRIMARY_INK
                    : undefined
                }
              />
            ))}
          </div>
          {others.length > 0 ? <Stack blocks={others} /> : null}
        </div>
      );
    }
    default:
      // title-body, table and blank: a title, then the blocks stacked.
      return (
        <div className="flex h-full flex-col gap-8 px-16 py-14">
          {title ? <TitleView block={title} /> : null}
          <Stack blocks={rest} chartHeight={280} className="flex-1" />
        </div>
      );
  }
}

/** The least a slide's content is drawn at to fit, before it is left to be cut off. */
const FIT_FLOOR = 0.55;

/**
 * A slide's content, drawn smaller when it runs past the slide's bottom edge, never cut off. It is
 * measured once the fonts are in (a fallback face lays out differently), down to 55%. On paper the
 * print page waits for it.
 */
function Fitted({ children, slide }: { children: ReactNode; slide: Slide }) {
  const box = useRef<HTMLDivElement>(null);
  const [fitting, setFitting] = useState(true);
  usePrintHold(fitting);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another slide is fitted afresh.
  useEffect(() => {
    let alive = true;
    const element = box.current;
    if (!element) return;
    // A new slide starts at its own size.
    delete element.dataset.fit;
    element.style.transform = "";
    element.style.width = "";
    element.style.height = "";
    setFitting(true);
    const frame = () =>
      new Promise<void>((done) =>
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame(() => requestAnimationFrame(() => done()))
          : setTimeout(done, 0),
      );
    void (async () => {
      await document.fonts?.ready;
      await frame();
      for (let attempt = 0; alive && attempt < 3; attempt += 1) {
        const overflow =
          element.scrollHeight / Math.max(element.clientHeight, 1);
        if (overflow <= 1.005) break;
        const current = Number(element.dataset.fit ?? 1);
        const scale = Math.max(current / overflow, FIT_FLOOR);
        element.dataset.fit = String(scale);
        element.style.transform = `scale(${scale})`;
        element.style.width = `${100 / scale}%`;
        element.style.height = `${100 / scale}%`;
        await frame();
        if (scale === FIT_FLOOR) break;
      }
      if (alive) setFitting(false);
    })();
    return () => {
      alive = false;
    };
  }, [slide]);
  return (
    <div
      className="size-full origin-top-left overflow-hidden"
      data-slot="slide-fit"
      ref={box}
    >
      {children}
    </div>
  );
}

/**
 * One slide at its own size: background, layout, footer and number, in the deck's theme. The theme
 * is the slide's alone: nothing around it (the rail, the stepper, Notes, Present, the presenter's
 * bar) takes it.
 */
export function SlideCanvas({
  slide,
  index,
  content,
  theme,
}: {
  slide: Slide;
  index: number;
  content: SlidesContent;
  theme?: ThemeOverride;
}) {
  const showNumber = content.slideNumbers !== false && index > 0;
  // Not over a picture that runs to the slide's edge.
  const showFooter = !!content.footer && index > 0 && slide.layout !== "image";
  const inDefault = useInDefaultDesign();
  // Dark is the deck's own scheme: a theme with a light surface keeps a light deck in a dark app.
  const mode = useDarkMode() ? "dark" : "light";
  const background = slideBackground(
    slide,
    inDefault,
    fillScheme(theme, mode) === "dark",
  );
  return (
    <ArtifactThemeScope design={designAttribute(inDefault)} theme={theme}>
      <div
        className={cn("relative overflow-hidden", BACKGROUND[background])}
        data-background={background}
        data-layout={slide.layout}
        data-slot="slide"
        style={{ width: SLIDE_WIDTH, height: SLIDE_HEIGHT }}
      >
        <SlideGroundContext.Provider value={background}>
          <Fitted slide={slide}>
            <SlideLayoutView slide={slide} />
          </Fitted>
        </SlideGroundContext.Provider>
        {showFooter || showNumber ? (
          <footer className="pointer-events-none absolute inset-x-16 bottom-5 flex items-center justify-between gap-6 text-sm text-muted-foreground">
            <span className="truncate">{showFooter ? content.footer : ""}</span>
            {showNumber ? (
              <span className="tabular-nums">{index + 1}</span>
            ) : null}
          </footer>
        ) : null}
      </div>
    </ArtifactThemeScope>
  );
}

/**
 * A slide scaled to fit the width it is given (and, with `fitHeight`, the height too), keeping
 * 16:9. The slide is drawn at its own size and scaled as a whole.
 */
export function ScaledSlide({
  children,
  fitHeight = false,
  className,
  frameClassName,
}: {
  children: ReactNode;
  fitHeight?: boolean;
  className?: string;
  /** For the box the slide fills exactly (its edge, its corners), not the room around it. */
  frameClassName?: string;
}) {
  const [measure, bounds] = useMeasure({ offsetSize: true });
  const scale = bounds.width
    ? fitHeight && bounds.height
      ? Math.min(bounds.width / SLIDE_WIDTH, bounds.height / SLIDE_HEIGHT)
      : bounds.width / SLIDE_WIDTH
    : 0;
  return (
    <div
      className={cn(
        "relative w-full",
        fitHeight ? "flex h-full items-center justify-center" : "",
        className,
      )}
      ref={measure}
      style={fitHeight ? undefined : { aspectRatio: "16 / 9" }}
    >
      <div
        className={cn("shrink-0 overflow-hidden", frameClassName)}
        style={{
          width: SLIDE_WIDTH * scale,
          height: SLIDE_HEIGHT * scale,
          visibility: scale ? "visible" : "hidden",
        }}
      >
        <div
          style={{
            width: SLIDE_WIDTH,
            height: SLIDE_HEIGHT,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown", "PageDown", " "]);
const PREVIOUS_KEYS = new Set(["ArrowLeft", "ArrowUp", "PageUp"]);

function Thumbnails({
  content,
  theme,
  current,
  onPick,
  vertical,
}: {
  content: SlidesContent;
  theme: ThemeOverride | undefined;
  current: number;
  onPick: (index: number) => void;
  vertical: boolean;
}) {
  const rail = useRef<HTMLElement>(null);
  // Keeps the current slide's thumbnail in view by scrolling the rail alone, never the page.
  useEffect(() => {
    const box = rail.current;
    const thumb = box?.querySelector<HTMLElement>(`[data-index="${current}"]`);
    if (!box || !thumb) return;
    if (vertical) {
      const top = thumb.offsetTop;
      if (top < box.scrollTop) box.scrollTop = top;
      else if (top + thumb.offsetHeight > box.scrollTop + box.clientHeight)
        box.scrollTop = top + thumb.offsetHeight - box.clientHeight;
    } else {
      const left = thumb.offsetLeft;
      if (left < box.scrollLeft) box.scrollLeft = left;
      else if (left + thumb.offsetWidth > box.scrollLeft + box.clientWidth)
        box.scrollLeft = left + thumb.offsetWidth - box.clientWidth;
    }
  }, [current, vertical]);
  return (
    <nav
      aria-label="Slides"
      className={cn(
        "relative flex shrink-0 gap-2",
        vertical
          ? "h-full w-full flex-col overflow-y-auto pr-1"
          : "overflow-x-auto pb-1",
      )}
      data-slot="slide-thumbnails"
      ref={rail}
    >
      {byPosition(content.slides).map(({ item: slide, key }, index) => (
        <button
          aria-current={index === current ? "true" : undefined}
          aria-label={`Slide ${index + 1}`}
          className={cn(
            "group flex shrink-0 items-start gap-1.5 rounded-md p-1 text-left focus-visible:outline-2 focus-visible:outline-ring",
            vertical ? "w-full" : "w-28",
            index === current ? "bg-accent" : "hover:bg-muted",
          )}
          data-index={index}
          key={slide.id ?? key}
          onClick={() => onPick(index)}
          type="button"
        >
          <span className="w-4 shrink-0 pt-0.5 text-right text-xs tabular-nums text-muted-foreground">
            {index + 1}
          </span>
          <span
            className={cn(
              "pointer-events-none block min-w-0 flex-1 overflow-hidden rounded-md ring-1",
              index === current ? "ring-ring" : "ring-border",
            )}
          >
            <ScaledSlide>
              <SlideCanvas
                content={content}
                index={index}
                slide={slide}
                theme={theme}
              />
            </ScaledSlide>
          </span>
        </button>
      ))}
    </nav>
  );
}

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};
type WebkitElement = HTMLElement & { webkitRequestFullscreen?: () => void };

/** What fills the screen, in Safari before 16.4 by its own name too. */
function fullscreenElement(): Element | null {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function enterFullscreen(element: WebkitElement) {
  try {
    if (element.requestFullscreen)
      void element.requestFullscreen().catch(() => {});
    else element.webkitRequestFullscreen?.();
  } catch {
    // Refused: the overlay fills the window instead.
  }
}

function leaveFullscreen() {
  const doc = document as WebkitDocument;
  try {
    if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {});
    else doc.webkitExitFullscreen?.();
  } catch {
    // Already out.
  }
}

/** How long the pointer rests before the presenter's bar and the cursor step aside. */
const IDLE_MS = 2500;

/** Whether the pointer has rested over `area` for a while, as a slideshow hides its cursor. */
function useIdle(area: { current: HTMLElement | null }): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    let timer = setTimeout(() => setIdle(true), IDLE_MS);
    const moved = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), IDLE_MS);
    };
    element.addEventListener("pointermove", moved);
    element.addEventListener("pointerdown", moved);
    return () => {
      clearTimeout(timer);
      element.removeEventListener("pointermove", moved);
      element.removeEventListener("pointerdown", moved);
    };
  }, [area]);
  return idle;
}

/** The deck shown full screen, to present: the slide as large as the screen allows. */
function Presenting({
  content,
  theme,
  current,
  go,
  onExit,
}: {
  content: SlidesContent;
  theme: ThemeOverride | undefined;
  current: number;
  go: (index: number) => void;
  onExit: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [notes, setNotes] = useState(false);
  const idle = useIdle(stage);
  const slide = content.slides[current] as Slide;

  useEffect(() => {
    const element = stage.current;
    element?.focus();
    // The whole screen, past the browser's tabs and address bar, as Google Slides and PowerPoint for
    // the web present. Where the browser has none for a page (an iPhone), the overlay fills the
    // window instead.
    if (element) enterFullscreen(element);
    const left = () => {
      if (!fullscreenElement()) onExit();
    };
    document.addEventListener("fullscreenchange", left);
    document.addEventListener("webkitfullscreenchange", left);
    return () => {
      document.removeEventListener("fullscreenchange", left);
      document.removeEventListener("webkitfullscreenchange", left);
      if (fullscreenElement()) leaveFullscreen();
    };
  }, [onExit]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (NEXT_KEYS.has(event.key)) go(current + 1);
    else if (PREVIOUS_KEYS.has(event.key)) go(current - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(content.slides.length - 1);
    else if (event.key === "n" || event.key === "N")
      setNotes((shown) => !shown);
    else if (event.key === "Escape") onExit();
    else return;
    event.preventDefault();
  };

  return (
    <div
      aria-label="Presenting"
      aria-modal="true"
      className={cn(
        "fixed inset-0 z-50 flex flex-col bg-sidebar outline-none",
        idle && "cursor-none",
      )}
      data-idle={idle ? "" : undefined}
      data-slot="slides-presenting"
      onKeyDown={onKeyDown}
      ref={stage}
      role="dialog"
      tabIndex={-1}
    >
      {/* A click on the slide goes to the next one. It is not a button: a button's contents are not
          read out, and the slide is what a screen reader has to read. The keyboard moves on with the
          arrow keys and Space, and the Next slide button below does the same. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the stage's own keys (above) move the slides. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: see the comment above. */}
      <div
        className={cn(
          "min-h-0 flex-1 p-4",
          idle ? "cursor-none" : "cursor-pointer",
        )}
        data-slot="slides-presenting-slide"
        onClick={() => go(current + 1)}
      >
        <ScaledSlide fitHeight>
          <SlideCanvas
            content={content}
            index={current}
            slide={slide}
            theme={theme}
          />
        </ScaledSlide>
      </div>
      {notes && slide.notes ? (
        <div className="max-h-40 overflow-y-auto border-t border-border bg-background px-6 py-3 text-sm">
          <SlideMarkdown>{slide.notes}</SlideMarkdown>
        </div>
      ) : null}
      {/* Out of the way while the person only talks, back on a move of the mouse or a Tab to it. */}
      <div
        className={cn(
          "flex items-center justify-between gap-2 px-4 pb-3 text-xs text-muted-foreground transition-opacity duration-300 focus-within:opacity-100",
          idle && "opacity-0",
        )}
        data-slot="slides-presenting-bar"
      >
        <span className="tabular-nums">
          {current + 1} / {content.slides.length}
        </span>
        <div className="flex items-center gap-1">
          <Button
            aria-label="Previous slide"
            disabled={current === 0}
            onClick={() => go(current - 1)}
            size="icon-sm"
            variant="ghost"
          >
            <IconChevronLeft />
          </Button>
          <Button
            aria-label="Next slide"
            disabled={current === content.slides.length - 1}
            onClick={() => go(current + 1)}
            size="icon-sm"
            variant="ghost"
          >
            <IconChevronRight />
          </Button>
          <Button
            aria-pressed={notes}
            onClick={() => setNotes((shown) => !shown)}
            size="sm"
            variant="ghost"
          >
            <IconNotes />
            Notes
          </Button>
          <Button onClick={onExit} size="sm" variant="ghost">
            <IconMinimize />
            Exit
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * A deck: the current slide, its speaker notes, a rail of every slide, buttons and the keyboard to
 * move through it, and Present to show it full screen. Beside the slide when there is room, the
 * rail runs down the side; in a narrow panel it runs under it.
 *
 * `mode: "thumbnail"` draws the first slide alone, for a card or a list.
 */
export function SlidesView({
  content,
  theme,
  mode,
  slide: controlled,
  onSlideChange,
}: KindViewProps<SlidesContent> & {
  /** The slide shown, for a viewer that keeps it in its address. */
  slide?: number;
  onSlideChange?: (index: number) => void;
}) {
  const { theme: merged, inDefault } = artifactTheme(content.theme, theme);
  const [own, setOwn] = useState(0);
  const count = content.slides.length;
  const current = Math.min(Math.max(controlled ?? own, 0), count - 1);
  const [presenting, setPresenting] = useState(false);
  const [notesOpen, setNotesOpen] = useState(true);
  const [measure, bounds] = useMeasure({ offsetSize: true });
  const wide = bounds.width >= 720;

  const go = useCallback(
    (index: number) => {
      const next = Math.min(Math.max(index, 0), count - 1);
      setOwn(next);
      onSlideChange?.(next);
    },
    [count, onSlideChange],
  );
  const exit = useCallback(() => setPresenting(false), []);

  if (mode === "thumbnail") {
    const first = content.slides[0] as Slide;
    // The whole first slide, drawn at its own 960 by 540 and scaled to fit the box it is given, so a
    // card shorter than 16:9 shows all of it, title to last line, on the surface around it. Given no
    // height, it is as tall as its width makes it.
    return (
      <DefaultDesignContext.Provider value={inDefault}>
        <div
          className="flex h-full items-center justify-center bg-muted p-3"
          data-kind="slides"
          data-mode="thumbnail"
        >
          <ScaledSlide
            fitHeight
            frameClassName="rounded-md shadow-xs ring-1 ring-border"
          >
            <SlideCanvas
              content={content}
              index={0}
              slide={first}
              theme={merged}
            />
          </ScaledSlide>
        </div>
      </DefaultDesignContext.Provider>
    );
  }

  const slide = content.slides[current] as Slide;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (NEXT_KEYS.has(event.key)) go(current + 1);
    else if (PREVIOUS_KEYS.has(event.key)) go(current - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(count - 1);
    else if (event.key === "f" || event.key === "F") setPresenting(true);
    else return;
    event.preventDefault();
  };

  return (
    <DefaultDesignContext.Provider value={inDefault}>
      <section
        aria-label="Slides"
        aria-roledescription="slide deck"
        className="flex w-full flex-col gap-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        data-kind="slides"
        data-mode="view"
        onKeyDown={onKeyDown}
        ref={measure}
        // The deck takes the arrow keys once it is focused, as a slide deck does.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the deck is a keyboard target for moving between slides.
        tabIndex={0}
      >
        <div className={cn("flex gap-3", wide ? "flex-row" : "flex-col")}>
          {wide ? (
            // As tall as the slide and its controls, scrolling within: never taller than the deck.
            <div className="relative w-36 shrink-0">
              <div className="absolute inset-0 flex">
                <Thumbnails
                  content={content}
                  current={current}
                  onPick={go}
                  theme={merged}
                  vertical
                />
              </div>
            </div>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <section
              aria-label={`Slide ${current + 1} of ${count}`}
              aria-roledescription="slide"
              className="overflow-hidden rounded-lg ring-1 ring-border"
            >
              <ScaledSlide>
                <SlideCanvas
                  content={content}
                  index={current}
                  slide={slide}
                  theme={merged}
                />
              </ScaledSlide>
            </section>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <Button
                  aria-label="Previous slide"
                  disabled={current === 0}
                  onClick={() => go(current - 1)}
                  size="icon-sm"
                  variant="ghost"
                >
                  <IconChevronLeft />
                </Button>
                <span
                  aria-live="polite"
                  className="min-w-12 text-center text-xs tabular-nums text-muted-foreground"
                >
                  {current + 1} / {count}
                </span>
                <Button
                  aria-label="Next slide"
                  disabled={current === count - 1}
                  onClick={() => go(current + 1)}
                  size="icon-sm"
                  variant="ghost"
                >
                  <IconChevronRight />
                </Button>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  aria-expanded={notesOpen}
                  onClick={() => setNotesOpen((open) => !open)}
                  size="sm"
                  variant="ghost"
                >
                  <IconNotes />
                  Notes
                </Button>
                <Button
                  onClick={() => setPresenting(true)}
                  size="sm"
                  variant="outline"
                >
                  {wide ? <IconPresentation /> : <IconMaximize />}
                  Present
                </Button>
              </div>
            </div>
            {notesOpen ? (
              <section
                aria-label="Speaker notes"
                className="rounded-lg bg-muted px-4 py-3 text-sm"
                data-slot="slide-notes"
              >
                <p className="mb-1 text-xs font-medium text-muted-foreground">
                  Speaker notes
                </p>
                {slide.notes ? (
                  <SlideMarkdown>{slide.notes}</SlideMarkdown>
                ) : (
                  <p className="text-muted-foreground">
                    No notes for this slide.
                  </p>
                )}
              </section>
            ) : null}
          </div>
        </div>
        {!wide ? (
          <Thumbnails
            content={content}
            current={current}
            onPick={go}
            theme={merged}
            vertical={false}
          />
        ) : null}
      </section>
      {presenting ? (
        <Presenting
          content={content}
          current={current}
          go={go}
          onExit={exit}
          theme={merged}
        />
      ) : null}
    </DefaultDesignContext.Provider>
  );
}
