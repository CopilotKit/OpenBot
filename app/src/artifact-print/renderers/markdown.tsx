import { type ComponentProps, useMemo } from "react";
import { BotMarkdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { ImagePlaceholder, PrintImage } from "./image";

/**
 * Markdown an artifact carries, drawn by the reply's own renderer for paper.
 *
 * WHY NOT GalleryMarkdown AS IT IS. It is the same Streamdown, plugins and sanitising, and that is
 * what this keeps. Three things it brings belong to a screen: a link into the app goes through the
 * router (there is no router here), a table and a code block carry Copy and Download buttons (not on
 * paper), and fenced code is highlighted by a plugin fetched when first needed. So the controls are
 * off, links are plain links, code stays plain, and images are this page's own (`PrintImage`).
 *
 * IMAGES. Streamdown's sanitising keeps only web addresses, so `asset:` and `data:` sources are
 * written as addresses on a reserved name first and turned back into the stored image here. No
 * image is ever fetched.
 */
const STAND_IN = "https://print-image.openbot.invalid/";
const STORED_IMAGE =
  /asset:[0-9a-f]{64}|data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+/g;

export function PrintMarkdown({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  const { markdown, sources } = useMemo(() => {
    const found: string[] = [];
    const rewritten = children.replace(STORED_IMAGE, (source) => {
      found.push(source);
      return `${STAND_IN}${found.length - 1}`;
    });
    return { markdown: rewritten, sources: found };
  }, [children]);
  const components = useMemo(
    () => ({
      a: ({ href, children: words, ...rest }: ComponentProps<"a">) => (
        <a
          {...rest}
          className="underline underline-offset-2"
          href={href}
          rel="noreferrer noopener"
        >
          {words}
        </a>
      ),
      img: ({ src, alt }: ComponentProps<"img">) => (
        <MarkdownImage alt={alt ?? ""} sources={sources} src={src} />
      ),
      // The gallery table's frame (components/gallery/table.tsx), without a toolbar to copy from.
      table: ({ children: rows }: ComponentProps<"table">) => (
        <div className="print-avoid-break my-4 overflow-hidden rounded-lg border border-border">
          <table
            className="w-full border-collapse text-sm"
            data-streamdown="table"
          >
            {rows}
          </table>
        </div>
      ),
    }),
    [sources],
  );
  return (
    <BotMarkdown
      className={cn("print-markdown break-words", className)}
      components={components}
      controls={false}
      lineNumbers={false}
      mode="static"
    >
      {markdown}
    </BotMarkdown>
  );
}

function MarkdownImage({
  src,
  alt,
  sources,
}: {
  src: unknown;
  alt: string;
  sources: string[];
}) {
  const address = typeof src === "string" ? src : undefined;
  if (address?.startsWith(STAND_IN)) {
    const stored = sources[Number(address.slice(STAND_IN.length))];
    return (
      <PrintImage alt={alt} className="my-4 block rounded-lg" src={stored} />
    );
  }
  return (
    <ImagePlaceholder alt={alt || "An image from the web"} className="my-4" />
  );
}
