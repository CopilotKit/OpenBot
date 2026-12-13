import { memo } from "react";
import { Linking } from "react-native";
import {
  EnrichedMarkdownText,
  type MarkdownImageOccurrence,
  type MarkdownStyle,
} from "react-native-enriched-markdown";
import { useUniwind } from "uniwind";
import { FILE_REFERENCE_LINK } from "../markdown-file-links";
import { scheme } from "../scheme";
import { writtenSoFar } from "../streaming-markdown";
import { webLink } from "../web-link";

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

const styles = { light: messageStyle("light"), dark: messageStyle("dark") };
const markdownFlags = { hardSoftBreaks: true };

function openLink({ url }: { url: string }) {
  const link = webLink(url);
  if (link) void Linking.openURL(link.href).catch(() => {});
}

function resolveImage({ url }: MarkdownImageOccurrence) {
  return { uri: webLink(url)?.href ?? "" };
}

/**
 * A Bot's reply, as markdown, as the web app draws it. While it is `streaming` (the Bot is still writing it), what is
 * half written is closed or held back so no symbols show (../streaming-markdown.ts), and each new part fades in as it
 * comes. The text it is handed changes at most once a frame (../live-store.ts). Drawn again only when the text does.
 */
export const BotMarkdown = memo(function BotMarkdown({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const { theme } = useUniwind();
  return (
    <EnrichedMarkdownText
      markdown={streaming ? writtenSoFar(text) : text}
      streamingAnimation={streaming}
      flavor="github"
      md4cFlags={markdownFlags}
      markdownStyle={styles[theme === "dark" ? "dark" : "light"]}
      selectable
      allowFontScaling
      enableTaskListItemToggle={false}
      enableLinkPreview={false}
      onLinkPress={openLink}
      resolveImageSource={resolveImage}
    />
  );
});
