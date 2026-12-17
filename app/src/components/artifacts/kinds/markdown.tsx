import {
  type ComponentProps,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { WebImage } from "@/components/web-image";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyMarkdownComponents,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { hasMaths, withMathDelimiters } from "@/lib/maths";
import { cn } from "@/lib/utils";
import { HELD_IMAGE_TAG } from "@/lib/web-resources";
import { ImagePlaceholder } from "./image-placeholder";
import { useArtifactMedium, usePrintHold } from "./medium";
import { ArtifactAssetsContext } from "./theme";

/**
 * Markdown in an artifact (a document's prose, a slide's text, a dashboard's note), drawn by the
 * same renderer as a Bot's reply: the same Streamdown, components, plugins and sanitising.
 *
 * STORED PICTURES. Streamdown's sanitising keeps only web addresses, so a picture stored with the
 * artifact (`asset:<sha256>`) or written inline (`data:image/...`) is given a stand-in address
 * first and turned back into the stored picture here.
 *
 * ON PAPER (the export's print page) nothing is fetched and nothing is pressed: a picture from the
 * web is its placeholder, tables and code have no Copy or Download, and code is drawn plain rather
 * than waiting on the highlighter. A formula holds the page until the maths renderer is in.
 */
const STAND_IN = "https://artifact-image.openbot.invalid/";
const STORED_IMAGE =
  /asset:[0-9a-f]{64}|data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+/g;

/**
 * A document's words, set as a page: the typeset rules a Bot's reply is set by (`typeset.css`, tuned
 * for a document by `.typeset-document` in bot-markdown.css), with headings and lists drawn bare so those
 * rules reach them, and tables and code as a reply draws them.
 */
export const DOCUMENT_TYPESET_CLASS = "typeset typeset-reply typeset-document";

export function ArtifactMarkdown({
  children,
  className,
  page = false,
}: {
  children: string | undefined;
  className?: string;
  /** Set as a document's page (typeset), rather than as a card's or a slide's words. */
  page?: boolean;
}) {
  const medium = useArtifactMedium();
  const onPaper = medium === "print";
  const text = children ?? "";
  const { markdown, sources } = useMemo(() => {
    const found: string[] = [];
    const rewritten = text.replace(STORED_IMAGE, (source) => {
      found.push(source);
      return `${STAND_IN}${found.length - 1}`;
    });
    return { markdown: rewritten, sources: found };
  }, [text]);
  const components = useMemo(
    () => ({
      ...(page ? replyMarkdownComponents : markdownComponents),
      img: ({ src, alt }: ComponentProps<"img">) => (
        <MarkdownImage
          alt={alt ?? ""}
          held={undefined}
          onPaper={onPaper}
          sources={sources}
          src={src}
        />
      ),
      // A picture from another host, and a stored one's stand-in address (lib/web-resources.ts).
      [HELD_IMAGE_TAG]: ({
        alt,
        "data-web-image": held,
      }: {
        alt?: unknown;
        "data-web-image"?: unknown;
      }) => (
        <MarkdownImage
          alt={typeof alt === "string" ? alt : ""}
          held={typeof held === "string" ? held : undefined}
          onPaper={onPaper}
          sources={sources}
          src={undefined}
        />
      ),
    }),
    [sources, onPaper, page],
  );
  useMathsOnPaper(onPaper ? text : "");
  if (!children) return null;
  return (
    <BotMarkdown
      className={cn(
        "break-words",
        page && DOCUMENT_TYPESET_CLASS,
        onPaper && "print-markdown",
        className,
      )}
      components={components}
      controls={!onPaper}
      // A document's tables show every row; the page scrolls, not the table.
      tableMaxHeight={page ? "none" : undefined}
      lineNumbers={onPaper ? false : undefined}
      mode="static"
      plugins={onPaper ? undefined : markdownPlugins}
      remarkPlugins={replyRemarkPlugins}
    >
      {markdown}
    </BotMarkdown>
  );
}

/** On paper, hold the page until the maths renderer has drawn, when there is a formula. */
function useMathsOnPaper(markdown: string) {
  const wants = markdown !== "" && hasMaths(withMathDelimiters(markdown));
  const [loaded, setLoaded] = useState(false);
  usePrintHold(wants && !loaded);
  useEffect(() => {
    if (!wants) return;
    let alive = true;
    void import("@/lib/math-plugin")
      .then(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
          ),
      )
      .catch(() => {})
      .then(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [wants]);
}

/**
 * A picture in an artifact's words. A stored one (its stand-in, below) and one of this OpenBot's own
 * draw at once. One from another host arrives held, with no address to load
 * (`rehypeHoldWebResources`), and is drawn as Show image; on paper it stays a placeholder.
 */
function MarkdownImage({
  src,
  held,
  alt,
  sources,
  onPaper,
}: {
  src: unknown;
  /** The address of a picture from another host, which nothing has loaded. */
  held: string | undefined;
  alt: string;
  sources: string[];
  onPaper: boolean;
}) {
  const resolve = useContext(ArtifactAssetsContext);
  const address = typeof src === "string" ? src : held;
  let shown: string | undefined;
  if (address?.startsWith(STAND_IN)) {
    const stored = sources[Number(address.slice(STAND_IN.length))] ?? "";
    shown = stored.startsWith("asset:")
      ? resolve?.(stored.slice("asset:".length))
      : stored;
  } else if (held !== undefined) {
    return (
      <WebImage
        alt={alt}
        className="my-4 rounded-lg"
        imageClassName="my-4 block max-w-full rounded-lg"
        onPaper={onPaper}
        src={held}
      />
    );
  } else if (address && /^https?:\/\//i.test(address) && !onPaper) {
    // This OpenBot's own address: the hold let it through.
    shown = address;
  }
  if (!shown)
    return (
      <ImagePlaceholder
        alt={alt || "A picture from the web"}
        className="my-4 rounded-lg"
      />
    );
  return (
    <img
      alt={alt}
      className="my-4 block max-w-full rounded-lg"
      decoding="async"
      loading={onPaper ? "eager" : "lazy"}
      referrerPolicy="no-referrer"
      src={shown}
    />
  );
}
