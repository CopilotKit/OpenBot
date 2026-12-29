import { standardUI } from "@copilotkit/react-core/v2/generative-ui";
import {
  type ComponentType,
  isValidElement,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import { IconMicrophone, IconPhoto, IconVideo } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { HeldTile } from "@/components/web-image";
import { parseHTMLDocument } from "@/lib/trusted-types";
import { cssWithoutOutsideLoads, isOwnAddress } from "@/lib/web-resources";

/**
 * The interface components a Bot draws that load something from an address it wrote: Image, Video,
 * AudioPlayer, EntityCard, ImageGrid, CarouselMediaItem and HtmlView. Each is the standard one,
 * with the same props and words for the model, except that nothing from another host loads until
 * the person asks (lib/web-resources.ts says why).
 *
 * - Image, Video and AudioPlayer draw as a tile with Show image, Show video or Show audio, then as
 *   the standard component.
 * - EntityCard, ImageGrid and CarouselMediaItem keep their layout, each picture from another host a
 *   blank tile, with Show images under them.
 * - HtmlView's frame is sandboxed with no scripts, but a picture in it still loaded. Its markup now
 *   starts with a policy that lets it load nothing from anywhere but itself.
 *
 * Favicon, LinkCard and Citation load site icons from Google, and a Bot is not given them
 * (`OMITTED_STANDARD_COMPONENTS` in a2ui.ts).
 *
 * Every component, besides, takes its colours as a Bot writes them, as CSS ("a token or a CSS
 * colour"), and a colour of `url(https://…)` in a background is a picture that loads. So every
 * component a Bot can draw is wrapped in `withoutOutsideCss`, which drops whatever in a colour
 * would load from another host (`cssWithoutOutsideLoads`).
 */

type Props = Record<string, unknown>;

/** A prop that the standard components and OpenBot's own put into CSS as it is written. */
const CSS_PROP = /(colou?r|fill|stroke|background)s?$/i;

/**
 * `value` with every colour in it that would load from another host made harmless, at any depth
 * (a Badge's `badge.color`, an Svg's `rects[].fill`). Words, elements and handlers pass as they are.
 */
export function cssPropsWithoutOutsideLoads<T>(value: T, css = false): T {
  if (typeof value === "string")
    return (css ? cssWithoutOutsideLoads(value) : value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const cleaned = cssPropsWithoutOutsideLoads(item, css);
      if (cleaned !== item) changed = true;
      return cleaned;
    });
    return (changed ? next : value) as T;
  }
  if (
    value === null ||
    typeof value !== "object" ||
    isValidElement(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return value;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const cleaned =
      key === "children"
        ? item
        : cssPropsWithoutOutsideLoads(item, css || CSS_PROP.test(key));
    if (cleaned !== item) changed = true;
    next[key] = cleaned;
  }
  return (changed ? next : value) as T;
}

/** `Component`, drawn with `cssPropsWithoutOutsideLoads` of its props. */
// biome-ignore lint/suspicious/noExplicitAny: wraps a component of any props, which it passes on as they are.
export function withoutOutsideCss<C extends ComponentType<any>>(
  Component: C,
): C {
  function WithoutOutsideCss(props: Props) {
    const Drawn = Component as ComponentType<Props>;
    return <Drawn {...cssPropsWithoutOutsideLoads(props)} />;
  }
  WithoutOutsideCss.displayName = `WithoutOutsideCss(${Component.displayName ?? Component.name})`;
  /** The component it draws, for a test to see which one that is. */
  WithoutOutsideCss.wraps = Component;
  return WithoutOutsideCss as unknown as C;
}

function standard(name: string): ComponentType<Props> {
  const component = standardUI.components.get(name as never)?.component;
  if (!component) throw new Error(`The standard catalog has no ${name}.`);
  return component as unknown as ComponentType<Props>;
}

/** An address a Bot wrote that would load from another host. */
function outside(address: unknown): address is string {
  return (
    typeof address === "string" &&
    address.trim() !== "" &&
    !isOwnAddress(address)
  );
}

/**
 * A blank picture in the app's muted grey, at any size, for a picture held back inside a layout
 * that needs one there. Grey at partial strength reads on light and dark alike.
 */
const HELD_PICTURE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" preserveAspectRatio="xMidYMid slice"><rect width="48" height="48" fill="#8882"/><g fill="none" stroke="#8889" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" transform="translate(14 14)"><rect x="1" y="1" width="18" height="18" rx="3"/><circle cx="7" cy="7" r="1.6"/><path d="m1 15 5-5 9 9"/></g></svg>',
)}`;

/** Under a component whose pictures are held: Show images, at the size of its words. */
function ShowImages({
  onShow,
  children,
}: {
  onShow: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-slot="held-web-media">
      {children}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <IconPhoto aria-hidden="true" className="size-4" />
        <span>Pictures from the web are hidden.</span>
        <Button onClick={onShow} size="xs" type="button" variant="outline">
          Show images
        </Button>
      </div>
    </div>
  );
}

const StandardImage = standard("Image");
export function A2UIImage(props: Props) {
  const [shown, setShown] = useState(false);
  if (shown || !outside(props.url)) return <StandardImage {...props} />;
  const label =
    typeof props.description === "string" && props.description.trim()
      ? props.description
      : "A picture from the web";
  return (
    <HeldTile
      action="Show image"
      address={props.url}
      className="rounded-lg"
      icon={IconPhoto}
      label={label}
      onShow={() => setShown(true)}
    />
  );
}

const StandardVideo = standard("Video");
export function A2UIVideo(props: Props) {
  const [shown, setShown] = useState(false);
  const captions = Array.isArray(props.captions)
    ? (props.captions as { url?: unknown }[])
    : [];
  // A YouTube video with no poster of its own shows YouTube's picture of it, from YouTube.
  const held =
    outside(props.url) ||
    outside(props.posterUrl) ||
    captions.some((track) => outside(track?.url));
  if (shown || !held) return <StandardVideo {...props} />;
  return (
    <HeldTile
      action="Show video"
      address={typeof props.url === "string" ? props.url : ""}
      className="rounded-lg"
      icon={IconVideo}
      label={
        typeof props.title === "string" && props.title
          ? props.title
          : "A video from the web"
      }
      onShow={() => setShown(true)}
    />
  );
}

const StandardAudio = standard("AudioPlayer");
export function A2UIAudioPlayer(props: Props) {
  const [shown, setShown] = useState(false);
  if (shown || !outside(props.url)) return <StandardAudio {...props} />;
  return (
    <HeldTile
      action="Show audio"
      address={props.url}
      className="rounded-lg"
      icon={IconMicrophone}
      label={
        typeof props.description === "string" && props.description
          ? props.description
          : "Audio from the web"
      }
      onShow={() => setShown(true)}
    />
  );
}

const StandardEntityCard = standard("EntityCard");
export function A2UIEntityCard(props: Props) {
  const [shown, setShown] = useState(false);
  if (shown || !outside(props.image)) return <StandardEntityCard {...props} />;
  return (
    <ShowImages onShow={() => setShown(true)}>
      <StandardEntityCard {...props} image={HELD_PICTURE} />
    </ShowImages>
  );
}

const StandardImageGrid = standard("ImageGrid");
export function A2UIImageGrid(props: Props) {
  const [shown, setShown] = useState(false);
  const images = Array.isArray(props.images)
    ? (props.images as { url?: unknown }[])
    : [];
  if (shown || !images.some((image) => outside(image?.url)))
    return <StandardImageGrid {...props} />;
  return (
    <ShowImages onShow={() => setShown(true)}>
      <StandardImageGrid
        {...props}
        images={images.map((image) =>
          outside(image?.url) ? { ...image, url: HELD_PICTURE } : image,
        )}
      />
    </ShowImages>
  );
}

const StandardCarouselMediaItem = standard("CarouselMediaItem");
export function A2UICarouselMediaItem(props: Props) {
  const [shown, setShown] = useState(false);
  if (shown || !outside(props.url))
    return <StandardCarouselMediaItem {...props} />;
  return (
    <StandardCarouselMediaItem {...props} lightbox={false} url={HELD_PICTURE}>
      {props.children as ReactNode}
      <span className="flex">
        <Button
          onClick={(event) => {
            event.stopPropagation();
            setShown(true);
          }}
          size="xs"
          type="button"
          variant="outline"
        >
          Show image
        </Button>
      </span>
    </StandardCarouselMediaItem>
  );
}

/**
 * An HtmlView's frame loads nothing from anywhere but the markup itself (inline styles, `data:`
 * pictures). The frame already runs no scripts.
 */
export const HTML_VIEW_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

/**
 * `html` as an HtmlView draws it: its own policy first in its head, and without what a policy does
 * not stop, a `<meta http-equiv>` (a refresh goes to another address by itself) and a `<link>`
 * (a DNS prefetch or a preconnect reaches a host with no request a policy sees).
 */
export function htmlViewMarkup(html: string): string {
  const page = parseHTMLDocument(html);
  for (const element of page.querySelectorAll("meta[http-equiv], link"))
    element.remove();
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = HTML_VIEW_POLICY;
  page.head.prepend(policy);
  // A page without a doctype stays in quirks mode, as it was drawn before.
  const doctype = page.doctype ? "<!doctype html>" : "";
  return doctype + page.documentElement.outerHTML;
}

const StandardHtmlView = standard("HtmlView");
export function A2UIHtmlView(props: Props) {
  const html = typeof props.html === "string" ? props.html : "";
  const markup = useMemo(() => htmlViewMarkup(html), [html]);
  return <StandardHtmlView {...props} html={markup} />;
}

/** OpenBot's own drawing of a standard component, by its name. */
export const MEDIA_COMPONENTS: Record<string, ComponentType<Props>> = {
  Image: A2UIImage,
  Video: A2UIVideo,
  AudioPlayer: A2UIAudioPlayer,
  EntityCard: A2UIEntityCard,
  ImageGrid: A2UIImageGrid,
  CarouselMediaItem: A2UICarouselMediaItem,
  HtmlView: A2UIHtmlView,
};

/**
 * An override for every standard component a Bot is given, but `omitted`: OpenBot's own drawing of
 * it where `own` or `MEDIA_COMPONENTS` has one, else the standard one, each `withoutOutsideCss`.
 */
export function overridesWithoutOutsideLoads(
  omitted: readonly string[],
  // biome-ignore lint/suspicious/noExplicitAny: each takes the props of the component it replaces.
  own: Record<string, ComponentType<any>>,
): Record<string, { component: ComponentType<Props> }> {
  const overrides: Record<string, { component: ComponentType<Props> }> = {};
  for (const [name, definition] of standardUI.components) {
    if (omitted.includes(name)) continue;
    const drawn =
      own[name] ??
      MEDIA_COMPONENTS[name] ??
      (definition.component as unknown as ComponentType<Props>);
    overrides[name] = { component: withoutOutsideCss(drawn) };
  }
  return overrides;
}
