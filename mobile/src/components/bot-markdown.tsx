import { memo, useCallback, useMemo, useRef, useState } from "react";
import { Linking } from "react-native";
import {
  EnrichedMarkdownText,
  type MarkdownImageOccurrence,
  type MarkdownLinkBlock,
  type MarkdownStyle,
} from "react-native-enriched-markdown";
import { useUniwind } from "uniwind";
import { serverUrl } from "../auth";
import {
  HELD_IMAGE_LINK,
  heldImageAddress,
  heldImageHost,
  imageSource,
  loadingAddress,
  replyMarkdown,
} from "../held-images";
import { FILE_REFERENCE_LINK } from "../markdown-file-links";
import { scheme } from "../scheme";
import { webLink } from "../web-link";
import { HeldImage } from "./held-image";

function messageStyle(theme: keyof typeof scheme): MarkdownStyle {
  const colors = scheme[theme];
  const color = colors.foreground;
  const muted = colors["muted-foreground"];
  const borderColor = colors.border;
  const body = { color, fontFamily: "Inter_400Regular", lineHeight: 24 };
  const heading = {
    color,
    fontFamily: "Inter_600SemiBold",
    fontWeight: "normal",
  };
  return {
    paragraph: { ...body, marginBottom: 12 },
    h1: heading,
    h2: heading,
    h3: heading,
    h4: heading,
    h5: heading,
    h6: heading,
    strong: { fontFamily: "Inter_700Bold", fontWeight: "normal" },
    link: { color, underline: true },
    // Give file names a little weight while keeping them as native links that wrap with the surrounding text.
    linkVariants: {
      [FILE_REFERENCE_LINK]: {
        color,
        underline: true,
        fontFamily: "Inter_500Medium",
      },
      // A picture from another host inside a sentence, held until it is tapped (../held-images.ts): a small
      // outlined button in the text, as the web app's Show image button.
      [HELD_IMAGE_LINK]: {
        color,
        underline: false,
        fontFamily: "Inter_500Medium",
        pill: {
          borderRadius: 6,
          borderWidth: 1,
          borderColor,
          paddingHorizontal: 8,
          paddingVertical: 2,
        },
      },
    },
    list: { ...body, bulletColor: muted, markerColor: muted, marginLeft: 4 },
    blockquote: { ...body, borderColor, backgroundColor: colors.muted },
    code: {
      color,
      fontSize: 13,
      // The native renderer draws to the line bounds. A quiet surface keeps that fill from
      // looking like a control at the height of the surrounding sentence.
      backgroundColor: colors.secondary,
      borderColor: colors.secondary,
    },
    codeBlock: {
      color,
      backgroundColor: colors.muted,
      borderColor,
      syntaxColors: {
        keyword: colors.destructive,
        string: colors.success,
        number: color,
        constant: color,
        comment: muted,
        function: color,
        type: color,
        property: color,
        tag: colors.success,
        attribute: color,
      },
    },
    table: {
      ...body,
      headerFontFamily: heading.fontFamily,
      headerTextColor: color,
      headerBackgroundColor: colors.muted,
      rowEvenBackgroundColor: colors.card,
      rowOddBackgroundColor: colors.card,
      borderColor,
    },
    taskList: {
      checkedColor: color,
      checkmarkColor: colors["primary-foreground"],
      borderColor: muted,
      checkedTextColor: color,
    },
    thematicBreak: { color: borderColor },
    math: { color, backgroundColor: colors.muted },
    inlineMath: { color },
  };
}

/**
 * A Bot's words in a card (a dock request's question, an approval's words, Keep going?'s summary): the same
 * renderer and rules as its reply, in the card's own type, 13.5 on a 19 line, its blocks close together, as the
 * web app's `card-words`. The muted tone is the card's, for words under its heading.
 */
function cardStyle(theme: keyof typeof scheme, tone: "default" | "muted") {
  const reply = messageStyle(theme);
  const color =
    tone === "muted"
      ? scheme[theme]["muted-foreground"]
      : scheme[theme].foreground;
  const body = {
    color,
    fontFamily: "Inter_400Regular",
    fontSize: 13.5,
    lineHeight: 19,
  };
  return {
    ...reply,
    paragraph: { ...body, marginBottom: 6 },
    strong: { ...reply.strong, color },
    link: { ...reply.link, color },
    list: { ...reply.list, ...body, marginBottom: 6 },
  } satisfies MarkdownStyle;
}

const styles = {
  reply: { light: messageStyle("light"), dark: messageStyle("dark") },
  card: {
    light: cardStyle("light", "default"),
    dark: cardStyle("dark", "default"),
  },
  "card-muted": {
    light: cardStyle("light", "muted"),
    dark: cardStyle("dark", "muted"),
  },
};
const markdownFlags = { hardSoftBreaks: true };

function openLink(url: string) {
  const link = webLink(url);
  if (link) void Linking.openURL(link.href).catch(() => {});
}

/** The origins whose pictures load at once: this phone's OpenBot server. */
const OWN_ORIGINS = [serverUrl];

/**
 * A Bot's reply, as markdown, as the web app draws it. While it is `streaming` (the Bot is still writing it), what is
 * half written is closed or held back so no symbols show (../streaming-markdown.ts), and each new part fades in as it
 * comes. The text it is handed changes at most once a frame (../live-store.ts). Drawn again only when the text does.
 *
 * A picture from another host is held until the person taps Show image, and loads from then on (../held-images.ts).
 */
export const BotMarkdown = memo(function BotMarkdown({
  text,
  streaming = false,
  size = "reply",
}: {
  text: string;
  streaming?: boolean;
  /** A reply's type, or a card's (`cardStyle`), plain or muted. */
  size?: keyof typeof styles;
}) {
  const { theme } = useUniwind();
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  // The renderer reads its image resolver like an event handler, so it reads what is shown through a ref.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const show = useCallback((address: string) => {
    const loading = loadingAddress(address);
    if (!loading) return;
    setShown((before) => new Set(before).add(loading));
  }, []);
  const markdown = useMemo(
    () => replyMarkdown(text, { streaming, origins: OWN_ORIGINS, shown }),
    [text, streaming, shown],
  );
  const resolveImage = useCallback(
    ({ url }: MarkdownImageOccurrence) =>
      imageSource(url, OWN_ORIGINS, shownRef.current),
    [],
  );
  const pressLink = useCallback(
    ({ url }: { url: string }) => {
      const held = heldImageAddress(url);
      if (held !== null) show(held);
      else openLink(url);
    },
    [show],
  );
  const renderers = useMemo(
    () => ({
      // A held picture on a line of its own is drawn as a tile with Show image, as the web app draws it.
      link: (block: MarkdownLinkBlock) => {
        const held = heldImageAddress(block.url);
        if (held === null) return undefined;
        return (
          <HeldImage
            alt={block.title}
            host={heldImageHost(held, OWN_ORIGINS)}
            onShow={() => show(held)}
          />
        );
      },
    }),
    [show],
  );
  return (
    <EnrichedMarkdownText
      markdown={markdown}
      streamingAnimation={streaming}
      flavor="github"
      md4cFlags={markdownFlags}
      markdownStyle={styles[size][theme === "dark" ? "dark" : "light"]}
      selectable
      allowFontScaling
      enableTaskListItemToggle={false}
      enableLinkPreview={false}
      onLinkPress={pressLink}
      resolveImageSource={resolveImage}
      renderers={renderers}
    />
  );
});
