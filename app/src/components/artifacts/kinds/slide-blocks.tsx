import type { BulletItem, SlideBlock } from "@openbot/shared/artifacts/kinds";
import {
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { byPosition } from "@/components/gallery/positions";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
  IconQuote,
  IconX,
} from "@/components/icons";
import { statusFill } from "@/components/ui/status-tint";
import { WebImage } from "@/components/web-image";
import { cn } from "@/lib/utils";
import { ArtifactChart } from "./chart";
import { CardsView, ChipsView, DiagramView } from "./designed-blocks";
import { ImagePlaceholder } from "./image-placeholder";
import { ArtifactMarkdown } from "./markdown";
import { useArtifactMedium } from "./medium";
import { MetricFigure } from "./metric";
import { sanitizeHtml } from "./sanitize";
import { ArtifactTable } from "./table";
import { HEADING_FONT, useImageSource } from "./theme";

/**
 * The blocks a slide is made of, drawn at the slide's own size (960 by 540) and scaled with it.
 * Type is set big here because the whole slide is shown smaller than it is drawn.
 */

/** Markdown in a slide: the reply's renderer, with paragraph spacing a slide wants. */
export function SlideMarkdown({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <ArtifactMarkdown
      className={cn(
        "[&_p]:my-0 [&_p+p]:mt-3 [&_ul]:my-2 [&_ol]:my-2 [&_code]:text-[length:inherit]",
        className,
      )}
    >
      {children}
    </ArtifactMarkdown>
  );
}

export function TitleView({
  block,
  size = "default",
}: {
  block: Extract<SlideBlock, { type: "title" }>;
  size?: "default" | "hero";
}) {
  return (
    <header className="min-w-0" data-block="title">
      {block.eyebrow ? (
        <p className="mb-3 text-base font-semibold tracking-wider text-muted-foreground uppercase">
          {block.eyebrow}
        </p>
      ) : null}
      <h2
        className={cn(
          "font-semibold tracking-tight text-balance",
          size === "hero" ? "text-6xl leading-none" : "text-4xl leading-tight",
        )}
        style={HEADING_FONT}
      >
        {block.text}
      </h2>
      {block.subtitle ? (
        <p
          className={cn(
            "mt-4 text-muted-foreground text-pretty",
            size === "hero" ? "text-2xl" : "text-xl",
          )}
        >
          {block.subtitle}
        </p>
      ) : null}
    </header>
  );
}

const TEXT_SIZE = { sm: "text-base", md: "text-xl", lg: "text-2xl" } as const;

function itemText(item: BulletItem) {
  return typeof item === "string" ? item : item.text;
}

function BulletsView({
  block,
}: {
  block: Extract<SlideBlock, { type: "bullets" }>;
}) {
  if (block.style === "chips") return <ChipsView items={block.items} />;
  const List = block.ordered ? "ol" : "ul";
  return (
    <List className="space-y-3 text-xl leading-snug" data-block="bullets">
      {byPosition(block.items).map(({ item, key }, index) => (
        <li className="flex gap-4" key={key}>
          {block.ordered ? (
            <span className="w-7 shrink-0 text-right font-semibold tabular-nums text-muted-foreground">
              {index + 1}.
            </span>
          ) : (
            <span
              aria-hidden="true"
              className="mt-2.5 size-2 shrink-0 rounded-full bg-primary"
            />
          )}
          <div className="min-w-0">
            <SlideMarkdown>{itemText(item)}</SlideMarkdown>
            {typeof item !== "string" && item.items.length > 0 ? (
              <ul className="mt-2 space-y-1.5 text-lg text-muted-foreground">
                {byPosition(item.items).map(({ item: sub, key: subKey }) => (
                  <li className="flex gap-3" key={subKey}>
                    <span
                      aria-hidden="true"
                      className="mt-2.5 h-0.5 w-3 shrink-0 bg-muted-foreground"
                    />
                    <SlideMarkdown className="min-w-0">{sub}</SlideMarkdown>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </li>
      ))}
    </List>
  );
}

export function ImageView({
  block,
  fill = false,
}: {
  block: Extract<SlideBlock, { type: "image" }>;
  /** Fill the space it is given, edge to edge, as an image slide's picture does. */
  fill?: boolean;
}) {
  const { src, held } = useImageSource(block.src);
  const onPaper = useArtifactMedium() === "print";
  const picture = (address: string, failed?: () => void) => (
    <img
      alt={block.alt}
      className={cn(
        "min-h-0 w-full flex-1",
        fill ? "h-full" : "rounded-lg",
        block.fit === "contain" ? "object-contain" : "object-cover",
      )}
      decoding="async"
      // On paper every picture is drawn before the page says it is ready.
      loading={onPaper ? "eager" : "lazy"}
      onError={failed}
      referrerPolicy="no-referrer"
      src={address}
    />
  );
  return (
    <figure
      className={cn("flex min-h-0 flex-col", fill ? "h-full" : "max-h-full")}
      data-block="image"
    >
      {src ? (
        picture(src)
      ) : held ? (
        // From another host: nothing loads until Show image is pressed (lib/web-resources.ts).
        <WebImage
          alt={block.alt}
          className={cn("flex-1", fill ? "h-full" : "rounded-lg")}
          render={picture}
          size="large"
          src={held}
        />
      ) : (
        <ImagePlaceholder
          alt={block.alt}
          className={cn("flex-1", fill ? "h-full" : "rounded-lg")}
          size="large"
        />
      )}
      {block.caption && !fill ? (
        <figcaption className="mt-2 text-base text-muted-foreground">
          {block.caption}
        </figcaption>
      ) : null}
    </figure>
  );
}

const CALLOUT = {
  neutral: {
    box: "bg-muted",
    icon: IconInfoCircle,
    ink: "text-muted-foreground",
  },
  positive: {
    box: "bg-success/10",
    icon: IconCircleCheck,
    ink: "text-success",
  },
  caution: {
    box: statusFill.warning,
    icon: IconAlertTriangle,
    ink: "text-warning",
  },
  negative: {
    box: statusFill.destructive,
    icon: IconX,
    ink: "text-destructive",
  },
} as const;

function CalloutView({
  block,
}: {
  block: Extract<SlideBlock, { type: "callout" }>;
}) {
  const tone = CALLOUT[block.tone ?? "neutral"];
  const Icon = tone.icon;
  return (
    <aside
      className={cn("flex gap-4 rounded-lg px-6 py-5", tone.box)}
      data-block="callout"
      data-tone={block.tone ?? "neutral"}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-1 size-6 shrink-0", tone.ink)}
      />
      <div className="min-w-0">
        {block.title ? (
          <p className="text-xl font-semibold">{block.title}</p>
        ) : null}
        <SlideMarkdown className={cn("text-lg", block.title && "mt-1")}>
          {block.text}
        </SlideMarkdown>
      </div>
    </aside>
  );
}

export function QuoteView({
  block,
  size = "default",
}: {
  block: Extract<SlideBlock, { type: "quote" }>;
  size?: "default" | "hero";
}) {
  return (
    <figure className="min-w-0" data-block="quote">
      <IconQuote
        aria-hidden="true"
        className={cn(
          "text-muted-foreground",
          size === "hero" ? "mb-4 size-12" : "mb-2 size-7",
        )}
      />
      <blockquote
        className={cn(
          "font-medium tracking-tight text-balance",
          size === "hero" ? "text-4xl leading-tight" : "text-2xl leading-snug",
        )}
        style={HEADING_FONT}
      >
        {block.text}
      </blockquote>
      {block.attribution ? (
        <figcaption
          className={cn(
            "text-muted-foreground",
            size === "hero" ? "mt-6 text-xl" : "mt-3 text-lg",
          )}
        >
          {block.attribution}
        </figcaption>
      ) : null}
    </figure>
  );
}

/** A picture from another host in an html block: where it stands, and what it is. */
type HeldPicture = { place: HTMLElement; src: string; alt: string };

/**
 * An html block. A picture from another host comes out of the sanitiser as an `<img
 * data-web-image>` with no address to load (sanitize.ts); each is swapped for a place of its own,
 * where Show image is drawn, as it is in a reply.
 */
export function HtmlView({ html }: { html: string }) {
  const offline = useArtifactMedium() === "print";
  // One object for as long as the markup is the same: React writes `innerHTML` again whenever the
  // object is a new one, and that would take away the places the held pictures are drawn in.
  const markup = useMemo(
    () => ({ __html: sanitizeHtml(html, { offline }) }),
    [html, offline],
  );
  const root = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<HeldPicture[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new markup is new pictures to hold.
  useLayoutEffect(() => {
    const block = root.current;
    if (!block) return;
    for (const image of block.querySelectorAll<HTMLImageElement>(
      "img[data-web-image]",
    )) {
      const place = document.createElement("span");
      place.className = "block";
      place.dataset.heldPicture = image.dataset.webImage ?? "";
      place.dataset.alt = image.alt;
      image.replaceWith(place);
    }
    setHeld(
      [...block.querySelectorAll<HTMLElement>("span[data-held-picture]")].map(
        (place) => ({
          place,
          src: place.dataset.heldPicture ?? "",
          alt: place.dataset.alt ?? "",
        }),
      ),
    );
  }, [markup]);
  return (
    <>
      <div
        className="min-w-0 text-xl leading-relaxed [&_a]:text-primary [&_a]:underline [&_svg]:max-w-full"
        data-block="html"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised with DOMPurify; scripts, handlers, styles and forms removed.
        dangerouslySetInnerHTML={markup}
        ref={root}
      />
      {held.map(({ place, src, alt }, index) =>
        createPortal(
          <WebImage
            alt={alt}
            className="my-2 rounded-lg"
            imageClassName="my-2 block max-w-full rounded-lg"
            size="large"
            src={src}
          />,
          place,
          `${index}-${src}`,
        ),
      )}
    </>
  );
}

/** Any block on a slide, sized for the slide. `chartHeight` is the room a chart has. */
export function SlideBlockView({
  block,
  chartHeight = 300,
}: {
  block: SlideBlock;
  chartHeight?: number;
}): ReactNode {
  switch (block.type) {
    case "title":
      return <TitleView block={block} />;
    case "text":
      return (
        <div data-block="text">
          <SlideMarkdown
            className={cn("leading-relaxed", TEXT_SIZE[block.size ?? "md"])}
          >
            {block.text}
          </SlideMarkdown>
        </div>
      );
    case "bullets":
      return <BulletsView block={block} />;
    case "image":
      return <ImageView block={block} />;
    case "chart":
      return (
        <div className="min-w-0" data-block="chart">
          {block.title ? (
            <p className="mb-1 text-lg font-semibold">{block.title}</p>
          ) : null}
          {block.caption ? (
            <p className="mb-3 text-base text-muted-foreground">
              {block.caption}
            </p>
          ) : null}
          <ArtifactChart
            framed={false}
            height={chartHeight}
            size="large"
            spec={block}
          />
        </div>
      );
    case "table":
      return (
        <div className="min-w-0" data-block="table">
          <ArtifactTable
            columns={block.columns}
            framed={false}
            rows={block.rows}
            size="large"
            title={block.caption}
          />
          {block.caption ? (
            <p className="mt-2 text-base text-muted-foreground">
              {block.caption}
            </p>
          ) : null}
        </div>
      );
    case "quote":
      return <QuoteView block={block} />;
    case "metric":
      return <MetricFigure metric={block} size="large" />;
    case "callout":
      return <CalloutView block={block} />;
    case "html":
      return <HtmlView html={block.html} />;
    case "cards":
      return <CardsView block={block} />;
    case "diagram":
      return <DiagramView block={block} />;
    default:
      return null;
  }
}
