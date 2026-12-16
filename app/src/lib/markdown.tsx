import { attachmentUrl as storedAttachmentUrl } from "@openbot/shared/attachments";
import { useRouter } from "@tanstack/react-router";
import {
  type ComponentProps,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  type CodeHighlighterPlugin,
  type CustomRenderer,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  type MathPlugin,
  type PluginConfig,
  Streamdown,
  type StreamdownProps,
} from "streamdown";
import { DiffCodeBlock } from "@/components/channels/diff-view";
import {
  IconFile,
  IconFileText,
  IconPresentation,
  IconTable,
} from "@/components/icons";
import { WebImage } from "@/components/web-image";
import {
  artifactClickTarget,
  openArtifactInApp,
} from "@/lib/artifacts/artifact-links";
import { attachmentAddress } from "@/lib/channels/attachments";
import { apiUrl } from "@/lib/embed/config";
import { isPlainClick } from "@/lib/link-clicks";
import {
  MarkdownTable,
  MarkdownTableHead,
  TABLE_EXPORT_SKIP,
} from "@/lib/markdown-table";
import { hasMaths, withMathDelimiters } from "@/lib/maths";
import {
  NO_SLACK_NAMES,
  remarkSlackMentions,
  type SlackNames,
} from "@/lib/slack/mentions";
import { looksLikeUnifiedDiff } from "@/lib/unified-diff";
import { cn } from "@/lib/utils";
import { rehypeHoldWebResources } from "@/lib/web-resources";

/**
 * Shared markdown rendering for Bot prose and tool results.
 *
 * Links open in a new tab with `noreferrer` because content can come from a model or remote MCP
 * server. A link to a page of the app itself, such as a task thread, opens in place, and so does a
 * link to one of this OpenBot's artifacts (lib/artifacts/artifact-links.ts).
 */

/**
 * A document this deployment can recognise, drawn as a chip rather than as underlined text.
 *
 * WHY A CHIP. A knowledge answer is mostly a claim plus the thing it came from, and those two want
 * to look different. Underlined blue text in the middle of a sentence reads as "more about this";
 * a chip with the file's own type on it reads as "this is the document", which is the whole point of
 * a connector that answers from a live system. It also survives the model's phrasing: whether it
 * writes "I found it in X" or lists three files, each one is drawn the same way.
 *
 * Recognition is by URL, and only document hosts this deployment knows about. Anything else is an
 * ordinary link, because a chip asserts "this is a file in a system you have connected" and that
 * is not something to claim about a URL a model wrote.
 */
const DRIVE_KINDS = [
  { match: "/document/", icon: IconFileText, label: "Doc" },
  { match: "/spreadsheets/", icon: IconTable, label: "Sheet" },
  { match: "/presentation/", icon: IconPresentation, label: "Slides" },
] as const;

export function documentChipKind(href: string | undefined) {
  if (!href) return null;

  let url: URL;
  try {
    url = new URL(href);
  } catch {
    // A relative or malformed href is not a recognised document, and is not worth throwing over.
    return null;
  }

  /*
   * Exact hosts, never a suffix test. `docs.google.com.evil.test` ends with the string and is
   * somebody else's domain, and a chip is a statement that this is a real file in a real connected
   * system — the one kind of link where dressing up an impostor does actual harm.
   */
  if (url.protocol !== "https:") return null;
  if (url.hostname === "docs.google.com") {
    const kind = DRIVE_KINDS.find((entry) =>
      url.pathname.includes(entry.match),
    );
    // A docs.google.com URL of some other shape is still a Drive document, just not one of the three.
    return kind ?? { match: "", icon: IconFile, label: "Drive" };
  }
  if (url.hostname === "drive.google.com") {
    return { match: "", icon: IconFile, label: "Drive" };
  }
  /*
   * Same exact-host rule as Drive: a chip asserts "this is a document in a system you have
   * connected", and notion.so.evil.test is somebody else's domain wearing the name.
   */
  if (url.hostname === "notion.so" || url.hostname === "www.notion.so") {
    return { match: "", icon: IconFileText, label: "Notion" };
  }
  return null;
}

/**
 * The app's own address a link names, as a path, or null for a link that leaves the app.
 *
 * A Bot links to one of its task threads by the path the app opens it at (`/channel/…`), and may
 * write it as a full address on this origin. Either is a page of the app, not somewhere else.
 */
export function inAppPath(
  href: string | undefined,
  origin = typeof window === "undefined" ? undefined : window.location.origin,
): string | null {
  if (!href) return null;
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  if (!origin) return null;
  try {
    const url = new URL(href);
    return url.origin === origin
      ? `${url.pathname}${url.search}${url.hash}`
      : null;
  } catch {
    return null;
  }
}

/**
 * The page of the app a link names, as a path, or null for a link that leaves the app or names the
 * server: any address under /api is the server's, not a page, and the router has nothing to open.
 */
export function appPagePath(href: string | undefined): string | null {
  const path = inAppPath(href);
  return path !== null && !path.startsWith("/api/") ? path : null;
}

/**
 * A link to a page of the app, opened in place the way the app's own links open. Sent to a new tab
 * it opened a second window inside OpenBot Desktop, and lost the conversation the person was in.
 * A modified click still does what the browser does with it.
 */
function AppLink({
  path,
  children,
  // Streamdown hands every link a new tab; a page of the app keeps the window it is in.
  target: _target,
  rel: _rel,
  ...rest
}: ComponentProps<"a"> & { path: string }) {
  const router = useRouter({ warn: false });
  return (
    <a
      {...rest}
      className="underline underline-offset-2 hover:no-underline"
      href={path}
      onClick={(event) => {
        if (!router || !isPlainClick(event)) return;
        // The app's own link to an artifact (`/?artifact=<id>`) opens it where the person is.
        const artifact = artifactClickTarget(event, path);
        event.preventDefault();
        if (artifact) openArtifactInApp(router, artifact);
        else void router.navigate({ to: path });
      }}
    >
      {children}
    </a>
  );
}

/**
 * A link that leaves the app, in a new tab, unless it is to one of this OpenBot's artifacts: then a
 * plain click opens the artifact here (lib/artifacts/artifact-links.ts), where the person is signed
 * in. OpenBot Desktop sends a new-tab link to the system browser, which is not.
 */
function OutsideLink({ href, children, ...rest }: ComponentProps<"a">) {
  const router = useRouter({ warn: false });
  return (
    <a
      {...rest}
      className="underline underline-offset-2 hover:no-underline"
      href={href}
      onClick={(event) => {
        if (!router) return;
        const artifact = artifactClickTarget(event, href);
        if (!artifact) return;
        event.preventDefault();
        openArtifactInApp(router, artifact);
      }}
      rel="noreferrer noopener"
      target="_blank"
    >
      {children}
    </a>
  );
}

/**
 * The address a link to a stored file downloads it from, or null for a link that is not one.
 *
 * A Bot that sends a file names it in its words, linked to the form a message stores
 * (`/api/attachments/<id>`, from the send's answer), or now and then to the API's own address. Read
 * as a page of the app, a click asked the router for it, found no such page and landed on home, so
 * the person never got the file from the words (found by the end-to-end pass). It is the file, from
 * the conversation's own address, the one the card's Download button uses.
 */
export function fileAddress(path: string): string | null {
  if (path.startsWith(storedAttachmentUrl(""))) return attachmentAddress(path);
  return /^\/api\/v2\/organizations\/[^/]+\/attachments\/[^/?#]+/.test(path)
    ? apiUrl(path)
    : null;
}

/**
 * A file the conversation was sent: its name, the stored form of its address, and the place on the
 * Bot's computer it was sent from (`computer_send_file`'s path), when the send named one.
 */
export type LinkedFile = { name: string; url: string; path?: string };

const NO_FILES: readonly LinkedFile[] = [];

/**
 * The files a conversation was sent (a Bot's `computer_send_file` and `send_file` answers, and its
 * pictures), for the Bot's words that
 * link one of them. The transcript provides it; a surface with no conversation has none.
 */
export const SentFilesContext = createContext<readonly LinkedFile[]>(NO_FILES);

/** Schemes that are never a link, whatever the rest of the address says. */
const NEVER_A_LINK = /^\s*(?:javascript|vbscript|data):/i;

/**
 * The folders and the name of a place on a computer, in order: `./decks/q3.pptx` and `decks/q3.pptx`
 * are both `["decks", "q3.pptx"]`. A scheme or a drive in front (`sandbox:`, `file://`, `C:`) is not
 * a folder, and neither is `.`.
 */
function placeParts(place: string): string[] {
  const parts = place.split(/[\\/]/);
  // `sandbox:/mnt/…`, `sandbox:q3.pptx`, `file:///…`, `C:\…`.
  parts[0] = (parts[0] ?? "").replace(/^[a-z][a-z0-9+.-]*:/i, "");
  return parts
    .map((part) => {
      try {
        return decodeURIComponent(part).trim();
      } catch {
        // A malformed escape is not a name worth throwing over; match it as written.
        return part.trim();
      }
    })
    .filter((part) => part !== "" && part !== ".");
}

/**
 * The place a link names, folders then the file's name, when it points at a place on a computer
 * rather than at an address the chat can open, or null for one that does not.
 *
 * A Bot that made a file sometimes links it by where it sits on its own computer: its workspace path
 * (`historical_mystery.pptx`, `decks/q3.pptx`), a folder there (`/tmp/outputs/q3.pptx`), or the
 * address some models give a file in their own sandbox (`sandbox:/mnt/data/q3.pptx`, `file:///…`).
 * A web address, a mail or phone link, and a protocol-relative address are addresses, not places on
 * a computer.
 */
export function linkedFilePlace(href: string): string[] | null {
  if (NEVER_A_LINK.test(href)) return null;
  if (/^(?:https?|mailto|tel):/i.test(href) || href.startsWith("//"))
    return null;
  const parts = placeParts(href.split(/[?#]/, 1)[0] ?? "");
  return parts.length > 0 ? parts : null;
}

/**
 * How many parts two places share, read from their ends: `original/a.csv` and `/w/original/a.csv`
 * share two.
 */
function sharedEnd(
  a: readonly string[],
  b: readonly string[],
  same: (x: string, y: string) => boolean,
): number {
  let shared = 0;
  while (
    shared < a.length &&
    shared < b.length &&
    same(a[a.length - 1 - shared] ?? "", b[b.length - 1 - shared] ?? "")
  )
    shared += 1;
  return shared;
}

/**
 * The stored address of the sent file a link's place names, or undefined for none.
 *
 * BY ITS PLACE, NOT ITS NAME. A Bot sent original/hubspot-cleanup.csv and revised/hubspot-cleanup.csv
 * and linked each by its folder; matched by the name alone, both links were the revised file. So a
 * link is a sent file only where one place ends the other (`original/a.csv` is the file sent as
 * `/workspace/original/a.csv`, and `a.csv` is either), never where they name different folders
 * (`drafts/a.csv` is not the file sent from `revised/`). Of the files that fit, the one whose place
 * shares most of the link's wins, and between files that share as much, the later send: a link by a
 * bare name that two sends share means the later one, as it always has.
 */
function sentFileAt(
  link: readonly string[],
  files: readonly (readonly [readonly string[], string])[],
  same: (x: string, y: string) => boolean,
): string | undefined {
  let found: string | undefined;
  let most = 0;
  for (const [place, url] of files) {
    const shared = sharedEnd(link, place, same);
    // A folder the two places disagree on: a different file, whatever its name.
    if (shared === 0 || shared < Math.min(link.length, place.length)) continue;
    if (shared >= most) {
      found = url;
      most = shared;
    }
  }
  return found;
}

/** The part of an HTML tree the link plugin reads and changes. */
type HastNode = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

/**
 * A rehype plugin: a link in a Bot's words that names, by its place on the Bot's computer, a file
 * the conversation was sent becomes a link to that stored file. `markdownComponents.a` then draws it
 * as the download the card's Download button is (`fileAddress`).
 *
 * WHY. Asked for a slide deck, a Bot made historical_mystery.pptx and sent it, and the card downloaded
 * it fine, but the Bot's words said "Download the presentation [blocked]". It had linked the file by
 * its workspace path, which no browser can open, and Streamdown's safety step (rehype-harden) swapped
 * the link for its words and a marker that reads like a security error. The person meant the file
 * the card holds, so that is where the link goes.
 *
 * RUNS BEFORE THE SANITIZER, which drops an href with a scheme it does not know (`sandbox:`,
 * `file:`) before anything after it can read the name. Only a name the conversation was sent is
 * changed, and only to the stored address of the file sent from the place it names
 * (`sentFileAt`), so it never makes a link out of anything else.
 *
 * THE FILES ARE ITS OPTIONS, NOT SOMETHING IT CLOSES OVER: Streamdown keeps one processor per set of
 * plugins, keyed by each plugin's name and the JSON of its options (as `remarkSlackMentions`). Each
 * is the place it was sent from (its name, for a send that named no place) and its stored address.
 */
export function rehypeSentFileLinks(options?: {
  files?: readonly (readonly [string, string])[];
}) {
  const files = (options?.files ?? []).map(
    ([place, url]) => [placeParts(place), url] as const,
  );
  const exact = (a: string, b: string) => a === b;
  const anyCase = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const visit = (node: HastNode) => {
    if (node.type === "element" && node.tagName === "a") {
      const href = node.properties?.href;
      const place = typeof href === "string" ? linkedFilePlace(href) : null;
      const url =
        place === null
          ? undefined
          : (sentFileAt(place, files, exact) ??
            sentFileAt(place, files, anyCase));
      if (url !== undefined)
        node.properties = { ...node.properties, href: url };
    }
    for (const child of node.children ?? []) visit(child);
  };
  return (tree: HastNode) => visit(tree);
}

const {
  raw: rehypeRaw,
  sanitize: rehypeSanitize,
  harden: hardenPluggable,
} = defaultRehypePlugins;
const [harden, hardenOptions] = hardenPluggable as unknown as [
  (...args: never[]) => unknown,
  Record<string, unknown>,
];

/**
 * Streamdown's own safety step, with one setting changed: a link it refuses is drawn as its words,
 * not as its words and " [blocked]" (rehype-harden's `linkBlockPolicy`, "text-only"). What it
 * refuses is unchanged: `javascript:`, `data:`, `file:`, `vbscript:` and anything it can't read as
 * an address are never links. A Bot's words are not a security report; a link the chat can't open
 * is still what the Bot meant to say.
 */
const hardenWithoutMarker = [
  harden,
  { ...hardenOptions, linkBlockPolicy: "text-only" },
] as const;

const rehypePluginsByFiles = new Map<
  string,
  NonNullable<StreamdownProps["rehypePlugins"]>
>();

/**
 * Where a link finds a sent file: the place it was sent from, or its name for a send that named no
 * place, or one whose place ends in another name than the file was stored under.
 */
function placeOf(file: LinkedFile): string {
  const end = file.path ? placeParts(file.path).at(-1) : undefined;
  return file.path && end?.toLowerCase() === file.name.trim().toLowerCase()
    ? file.path
    : file.name;
}

/** The text inside an HTML node, as written. */
function textOf(node: HastNode & { value?: string }): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

/**
 * A rehype plugin: a fenced block with no language whose text has a diff's shape (a `diff --git`
 * line, a `---` line over a `+++` one, or a hunk's `@@` header: `looksLikeUnifiedDiff`) is read as a
 * ```diff block, so it is drawn as the diff it is (`DiffCodeBlock`). A model labels most of its diffs;
 * the rest, pasted from a terminal, arrive bare. A block that names any language keeps it.
 */
export function rehypeDiffFences() {
  const visit = (node: HastNode, parent?: HastNode) => {
    if (
      node.type === "element" &&
      node.tagName === "code" &&
      parent?.tagName === "pre"
    ) {
      const classes = node.properties?.className;
      const named = (Array.isArray(classes) ? classes : [classes]).some(
        (name) => typeof name === "string" && name.startsWith("language-"),
      );
      if (!named && looksLikeUnifiedDiff(textOf(node)))
        node.properties = {
          ...node.properties,
          className: [
            ...(Array.isArray(classes) ? classes : classes ? [classes] : []),
            "language-diff",
          ],
        };
      return;
    }
    for (const child of node.children ?? []) visit(child, node);
  };
  return (tree: HastNode) => visit(tree);
}

/** The rehype plugins for a Bot's words, given the files its conversation was sent. */
function botRehypePlugins(
  files: readonly LinkedFile[],
): NonNullable<StreamdownProps["rehypePlugins"]> {
  // Only a stored file's own address, never anything else a caller handed in.
  const named = files
    .filter((file) => file.name && fileAddress(file.url) !== null)
    .map((file) => [placeOf(file), file.url] as const);
  const key = JSON.stringify(named);
  let plugins = rehypePluginsByFiles.get(key);
  if (!plugins) {
    plugins = [
      rehypeRaw,
      ...(named.length > 0
        ? [[rehypeSentFileLinks, { files: named }] as const]
        : []),
      rehypeSanitize,
      hardenWithoutMarker,
      // After the sanitizer, which keeps only the language classes it knows.
      rehypeDiffFences,
      /*
       * Last, on what is left to draw: nothing from another host loads until the person asks
       * (lib/web-resources.ts). A picture keeps its place as Show image (`BotImage`).
       */
      rehypeHoldWebResources,
    ] as NonNullable<StreamdownProps["rehypePlugins"]>;
    rehypePluginsByFiles.set(key, plugins);
  }
  return plugins;
}

/**
 * A link to a stored file: a download, so it never replaces the conversation. Saved under the
 * file's own name when the conversation was sent it, as the card's Download button saves it;
 * otherwise the server names it.
 */
function FileLink({
  address,
  children,
  // A download stays in the window it was asked from.
  target: _target,
  rel: _rel,
  ...rest
}: ComponentProps<"a"> & { address: string }) {
  const files = useContext(SentFilesContext);
  const name = files.findLast(
    (each) => fileAddress(each.url) === address,
  )?.name;
  return (
    <a
      {...rest}
      className="underline underline-offset-2 hover:no-underline"
      download={name ?? true}
      href={address}
    >
      {children}
    </a>
  );
}

/**
 * A picture in a Bot's words. One from another host arrives with no address to load
 * (`rehypeHoldWebResources` moved it to `data-web-image`) and is drawn as Show image; one of this
 * OpenBot's own draws at once.
 */
export function BotImage({
  node: _node,
  "data-web-image": held,
  src,
  alt,
  className,
  ...rest
}: ComponentProps<"img"> & { node?: unknown; "data-web-image"?: unknown }) {
  if (typeof held === "string")
    return (
      <WebImage
        alt={alt ?? ""}
        className="my-4 max-w-sm rounded-lg"
        imageClassName="my-4 block max-w-full rounded-lg"
        src={held}
      />
    );
  if (typeof src !== "string" || src === "") return null;
  return (
    <img
      {...rest}
      alt={alt}
      className={cn("my-4 block max-w-full rounded-lg", className)}
      decoding="async"
      loading="lazy"
      src={src}
    />
  );
}

export const markdownComponents = {
  // Streamdown's table, whose Copy and Download keep the table's links (`lib/markdown-table.tsx`).
  table: MarkdownTable,
  thead: MarkdownTableHead,
  a: ({ href, children, ...rest }: ComponentProps<"a">) => {
    const path = inAppPath(href);
    const file = path === null ? null : fileAddress(path);
    if (file !== null)
      return (
        <FileLink {...rest} address={file}>
          {children}
        </FileLink>
      );
    // Any other address under /api is the server's, not a page: the router has nothing to open.
    const page = appPagePath(href);
    if (page !== null)
      return (
        <AppLink {...rest} path={page}>
          {children}
        </AppLink>
      );
    const kind = documentChipKind(href);

    if (kind) {
      const Icon = kind.icon;
      return (
        <a
          {...rest}
          /*
           * A LINK AT THE SIZE OF THE WORDS AROUND IT, WITH THE DOCUMENT'S GLYPH IN FRONT. It used to
           * be a bordered pill in smaller type, which kept the line even but made the name harder to
           * read than the sentence it sat in, and a paragraph citing three documents read as three
           * boxes. Now it is underlined as every link is, and the glyph says it is a document and of
           * which kind. Nothing in it is taller than the text, so the line keeps its height.
           */
          className="underline underline-offset-2 hover:decoration-current"
          href={href}
          rel="noreferrer noopener"
          target="_blank"
        >
          <Icon
            aria-hidden
            className="mr-1 inline-block size-4 align-text-bottom text-muted-foreground"
          />
          {children}
          {/*
           * The type, for a screen reader and nobody else: the glyph says it to the eye. Left out of
           * a table's copy, as before.
           */}
          <span className="sr-only" {...TABLE_EXPORT_SKIP}>
            , {kind.label}
          </span>
        </a>
      );
    }

    return (
      <OutsideLink {...rest} href={href}>
        {children}
      </OutsideLink>
    );
  },
};

/** A block or inline element of the markdown, with only what the markdown itself gave it. */
function bare<
  Tag extends
    | "h1"
    | "h2"
    | "h3"
    | "h4"
    | "h5"
    | "h6"
    | "ul"
    | "ol"
    | "li"
    | "blockquote"
    | "hr"
    | "strong",
>(Tag: Tag, slot: string) {
  return function Bare({
    node: _node,
    ...props
  }: ComponentProps<Tag> & { node?: unknown }) {
    const Element = Tag as "div";
    return (
      <Element {...(props as ComponentProps<"div">)} data-streamdown={slot} />
    );
  };
}

/**
 * A Bot's reply in a conversation, set by shadcn/typeset (`typeset.css`, tuned by `.typeset-reply`
 * in bot-markdown.css). Pass both to `BotMarkdown`.
 *
 * WHY THE BARE ELEMENTS. Streamdown dresses its headings, lists, list items, quotes and rules in
 * Tailwind utilities (`mt-6 mb-2 text-2xl`, `list-inside`, `py-1 [&>p]:inline`, an italic muted
 * quote), and utilities outrank typeset, which keeps to the components layer so a component can
 * always win. Drawn bare, they take typeset's spacing and type instead. Each keeps the
 * `data-streamdown` name Streamdown gives it, and its own class from the markdown (a task list's
 * `contains-task-list`), which typeset reads. Links, tables and code are the app's or Streamdown's
 * components and keep their own styles: typeset leaves anything with `data-slot` alone.
 *
 * Streamdown spaces its blocks with `space-y-4`, a utility too; `.typeset-reply` in bot-markdown.css
 * hands that spacing back to typeset.
 */
export const replyMarkdownComponents = {
  ...markdownComponents,
  h1: bare("h1", "heading-1"),
  h2: bare("h2", "heading-2"),
  h3: bare("h3", "heading-3"),
  h4: bare("h4", "heading-4"),
  h5: bare("h5", "heading-5"),
  h6: bare("h6", "heading-6"),
  ul: bare("ul", "unordered-list"),
  ol: bare("ol", "ordered-list"),
  li: bare("li", "list-item"),
  blockquote: bare("blockquote", "blockquote"),
  hr: bare("hr", "horizontal-rule"),
  strong: bare("strong", "strong"),
};

export const REPLY_TYPESET_CLASS = "typeset typeset-reply";

type Highlighted = Parameters<
  NonNullable<Parameters<CodeHighlighterPlugin["highlight"]>[1]>
>[0];

/** [light, dark]: Streamdown colours each token with both and OpenBot's `.dark` class picks one. */
const CODE_THEMES: ["github-light", "github-dark"] = [
  "github-light",
  "github-dark",
];

let codePlugin: Promise<CodeHighlighterPlugin> | undefined;

/** Streamdown's code plugin, fetched the first time a code block is drawn and kept from then on. */
function loadCodePlugin(): Promise<CodeHighlighterPlugin> {
  codePlugin ??= import("@streamdown/code").then(({ createCodePlugin }) =>
    createCodePlugin({ themes: CODE_THEMES }),
  );
  return codePlugin;
}

let loadedCodePlugin: CodeHighlighterPlugin | undefined;

/**
 * Syntax highlighting for fenced code, through Streamdown's own code plugin (Shiki), on every surface
 * that draws a Bot's markdown, so a code block follows the theme switch without being redrawn.
 *
 * LOADED WITH THE FIRST CODE BLOCK, NOT WITH THE CHAT. `@streamdown/code` imports Shiki's full entry
 * and its JavaScript regex engine at the top, so importing it here statically put Shiki's core in the
 * chunk every conversation loads, highlighted code or not. Shiki's grammars and themes were already
 * separate chunks, fetched per language. This stands in for the plugin with the same interface,
 * answers "not ready yet" to the first code block (Streamdown draws the plain code and waits for the
 * callback, exactly as it does while a grammar loads) and hands every call on once the plugin is in.
 */
export const markdownPlugins: {
  code: CodeHighlighterPlugin;
  renderers: CustomRenderer[];
} = {
  /*
   * A fenced diff is drawn as a diff (components/channels/diff-view.tsx), not as code coloured by
   * Shiki's diff grammar: a header with the file and its +N −M, tinted rows, line numbers, a fold,
   * Copy and Download. Keyed on the fence's language alone, whoever wrote it; an unlabelled fence with
   * a diff's shape is labelled `diff` on the way in (`rehypeDiffFences`).
   */
  renderers: [
    { language: ["diff", "patch", "udiff"], component: DiffCodeBlock },
  ],
  code: {
    name: "shiki",
    type: "code-highlighter",
    getThemes: () => CODE_THEMES,
    supportsLanguage: (language) =>
      loadedCodePlugin?.supportsLanguage(language) ?? true,
    getSupportedLanguages: () =>
      loadedCodePlugin?.getSupportedLanguages() ?? [],
    highlight(options, callback) {
      if (loadedCodePlugin)
        return loadedCodePlugin.highlight(options, callback);
      loadCodePlugin()
        .then((plugin) => {
          loadedCodePlugin = plugin;
          const highlighted: Highlighted | null = plugin.highlight(
            options,
            callback,
          );
          if (highlighted) callback?.(highlighted);
        })
        .catch((error: unknown) => {
          // The code stays drawn, unhighlighted; say why rather than leave it plain for no reason.
          console.error("Couldn't load syntax highlighting:", error);
          codePlugin = undefined;
        });
      return null;
    },
  },
};

/** The part of a markdown tree this reads: a node, its text if it is text, and what it contains. */
type MarkdownNode = { type: string; value?: string; children?: MarkdownNode[] };

const LINE_ENDING = /\r\n|\r|\n/;

/**
 * Every line ending inside running text becomes a line break, the way a chat shows what was typed.
 *
 * Only `text` nodes are split. Fenced and inline code, and raw HTML, keep their text in `value` with
 * no children, so their line endings are never touched; a line ending inside a list item, a quote, a
 * link or emphasis is a break where the Bot put it.
 */
function breakLineEndings(node: MarkdownNode) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (
      child.type !== "text" ||
      !child.value ||
      !LINE_ENDING.test(child.value)
    ) {
      breakLineEndings(child);
      return [child];
    }
    return child.value
      .split(LINE_ENDING)
      .flatMap((line, index): MarkdownNode[] => [
        ...(index > 0 ? [{ type: "break" }] : []),
        ...(line ? [{ type: "text", value: line }] : []),
      ]);
  });
}

/**
 * The remark plugins for a Bot's reply in a conversation: Streamdown's own, a single line ending
 * drawn as a line break, and Slack's mention markup shown as names (`lib/slack/mentions.ts`).
 *
 * WHY. Markdown reads one line ending as a space and wants a blank line or two trailing spaces for a
 * new line. A Bot asked for something "one per line" writes `Red\nGreen\nBlue` and the reader saw
 * "Red Green Blue", while their own message beside it keeps every line they typed. In a chat a line
 * ending is a line ending. Streamdown has no setting for it; its docs point at `remark-breaks`, whose
 * last release was September 2023, so this is the same transform written here in a dozen lines.
 *
 * ONLY FOR REPLIES. A document, a SKILL.md or a tool's answer is markdown written to be read as
 * markdown, where a wrapped line is meant to join the line before it, and keeps Streamdown's
 * defaults. One array per set of Slack names, so Streamdown sees the same plugins on every render
 * while the conversation's names are the same.
 */
const replyPlugins = new WeakMap<
  SlackNames,
  NonNullable<StreamdownProps["remarkPlugins"]>
>();

export function replyRemarkPluginsFor(
  names: SlackNames,
): NonNullable<StreamdownProps["remarkPlugins"]> {
  let plugins = replyPlugins.get(names);
  if (!plugins) {
    plugins = [
      ...Object.values(defaultRemarkPlugins),
      () => (tree: MarkdownNode) => breakLineEndings(tree),
      [remarkSlackMentions, { names: [...names] }],
    ];
    replyPlugins.set(names, plugins);
  }
  return plugins;
}

/** A reply with no conversation's Slack names to hand: mentions still never show as ids. */
export const replyRemarkPlugins = replyRemarkPluginsFor(NO_SLACK_NAMES);

let mathPlugin: MathPlugin | undefined;
let mathLoad: Promise<void> | undefined;
const mathListeners = new Set<() => void>();

/** Streamdown's maths plugin and KaTeX's stylesheet, fetched the first time a formula is drawn. */
function loadMathPlugin() {
  mathLoad ??= import("@/lib/math-plugin")
    .then(({ math }) => {
      mathPlugin = math;
      for (const listener of mathListeners) listener();
    })
    .catch((error: unknown) => {
      // The formula stays drawn as its source; say why rather than leave it so for no reason.
      console.error("Couldn't load maths rendering:", error);
      mathLoad = undefined;
    });
  return mathLoad;
}

function onMathPlugin(listener: () => void) {
  mathListeners.add(listener);
  return () => {
    mathListeners.delete(listener);
  };
}

const currentMathPlugin = () => mathPlugin;

/** One plugin set per set the caller passes, so Streamdown sees the same object on every render. */
const withMath = new WeakMap<PluginConfig, PluginConfig>();
const NO_PLUGINS: PluginConfig = {};

function pluginsWithMath(
  plugins: PluginConfig | undefined,
  math: MathPlugin | undefined,
): PluginConfig | undefined {
  if (!math) return plugins;
  const base = plugins ?? NO_PLUGINS;
  let all = withMath.get(base);
  if (!all) {
    all = { ...base, math };
    withMath.set(base, all);
  }
  return all;
}

/**
 * Streamdown, for a Bot's words wherever they are drawn, with its maths drawn as formulas.
 *
 * Takes everything Streamdown takes. The markdown has its `\( \)` and `\[ \]` written in the `$$`
 * the maths plugin reads (`lib/maths.ts`), and the plugin is added to the caller's plugins.
 *
 * LOADED WITH THE FIRST FORMULA, NOT WITH THE CHAT, as the code plugin is. KaTeX and its stylesheet
 * are most of the weight of drawing maths, and most conversations have none. The first formula is
 * drawn as its source for the moment the plugin takes to arrive, then as a formula; every one after
 * that draws as a formula from the start. Once in, the plugin stays with every surface, so a reply
 * that grows a formula as it streams keeps the same plugins.
 */
export function BotMarkdown({
  children,
  plugins,
  files,
  /*
   * HALF-WRITTEN MARKDOWN IS CLOSED ONLY WHERE THE CALLER SAYS THE WORDS ARE STILL ARRIVING. Streamdown
   * closes what looks unclosed (an odd `**`, `__`, a backtick) on every draw by default, finished text
   * included. FOUND IN THE PARITY RUNS (EB PX-01, 12 Dec 2026): a finished reply linked a page whose
   * address holds `?__blob=`; the repair took that `__` for an unclosed bold, added `__` after the
   * last word, and the reply ended on a stray "__". Off unless asked for, on every surface.
   */
  parseIncompleteMarkdown = false,
  components,
  ...props
}: Omit<StreamdownProps, "children" | "rehypePlugins"> & {
  children: string;
  /**
   * The files sent with these words, for a surface that keeps them on the message (a group's).
   * Without it, the conversation's (`SentFilesContext`).
   */
  files?: readonly LinkedFile[];
}) {
  const conversationFiles = useContext(SentFilesContext);
  const sent = files ?? conversationFiles;
  const rehypePlugins = botRehypePlugins(sent);
  const markdown = useMemo(() => withMathDelimiters(children), [children]);
  const wantsMaths = hasMaths(markdown);
  const math = useSyncExternalStore(
    onMathPlugin,
    currentMathPlugin,
    currentMathPlugin,
  );
  useEffect(() => {
    if (wantsMaths && !math) void loadMathPlugin();
  }, [wantsMaths, math]);
  // A picture is `BotImage` unless the surface draws its own; either way a held one has no address.
  const withImages = useMemo(
    () => ({ img: BotImage, ...components }),
    [components],
  );
  return (
    // The links in the words read the same files (`FileLink`).
    <SentFilesContext.Provider value={sent}>
      <Streamdown
        parseIncompleteMarkdown={parseIncompleteMarkdown}
        {...props}
        components={withImages}
        rehypePlugins={rehypePlugins}
        plugins={pluginsWithMath(plugins, math)}
      >
        {markdown}
      </Streamdown>
    </SentFilesContext.Provider>
  );
}
