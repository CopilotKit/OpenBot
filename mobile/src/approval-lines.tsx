import { Button } from "heroui-native/button";
import { useState } from "react";
import { View } from "react-native";
import type { ApprovalPicture } from "./api/generated/model";
import { ChangeRows } from "./approval-change-rows";
import { ApprovalPictures } from "./approval-pictures";
import type { ApprovalCard } from "./approval-words";
import { Text } from "./components";
import { BotMarkdown } from "./components/bot-markdown";
import { Icon } from "./components/icon";
import { IconFile, IconFileText, IconPhoto } from "./icons";
import type { ApprovalFile, ApprovalLine } from "./shared-copy/tool-name";

/** How many lines of a share's text show before Show all, about the web card's few lines. */
const SHARE_LINES = 6;

/**
 * What a share would send, whole, as the web card shows it (app/src/components/approvals/share-details.tsx): a few
 * lines in a quiet box, then Show all to read the rest in place. Never its fields ("Preview", "Audience",
 * "Recipients"): the sentence above already says who reads it. The person allows only text they could read in full.
 */
export function ShareText({
  text,
  forBot = false,
  label = "What it would send",
}: {
  text: string;
  /** Instructions for another person's Bot: the caption says what they are, and they show on Show the instructions. */
  forBot?: boolean;
  /** What the text is, for a screen reader: a preview of the thing an action names is not a send. */
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const [shown, setShown] = useState(!forBot);
  if (!shown)
    return (
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        accessibilityState={{ expanded: false }}
        onPress={() => setShown(true)}
      >
        Show the instructions
      </Button>
    );
  return (
    <View className="gap-1">
      {/* The phone's soft fill: `muted` is its grey for words, so a box in it drew dark grey under dark words. */}
      <View className="rounded-lg bg-fill px-3 py-2">
        <Text
          accessibilityLabel={label}
          className="text-sm leading-5"
          numberOfLines={open ? undefined : SHARE_LINES}
          onTextLayout={(event) => {
            if (!open && event.nativeEvent.lines.length >= SHARE_LINES)
              setLong(true);
          }}
        >
          {text}
        </Text>
      </View>
      {long ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
        >
          {open ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </View>
  );
}

/**
 * The files a share would send, each as the web's compact file card draws it: its kind's mark, its name, and its kind
 * and size ("CSV · 96 bytes"), stacked for the narrow column. FOUND IN THE PHONE PARITY LIST (2 Jan 2027): the phone's
 * card showed a group reply's words and never the file it carried, so the person allowed a file they never saw.
 */
function SharedFiles({ files }: { files: readonly ApprovalFile[] }) {
  if (files.length === 0) return null;
  return (
    <View accessibilityLabel="Files it would send" className="gap-2">
      {files.map((file) => (
        <View
          key={file.id}
          accessible
          accessibilityLabel={`File it would send: ${file.name}, ${file.said}`}
          className="flex-row items-center gap-3 rounded-xl border border-border bg-surface p-3"
        >
          <View className="size-10 items-center justify-center rounded-lg bg-fill">
            <Icon
              icon={fileMark(file.mimeType)}
              size={20}
              color="accent-muted"
            />
          </View>
          <View className="min-w-0 flex-1">
            <Text numberOfLines={1} className="font-medium text-sm leading-5">
              {file.name}
            </Text>
            <Text variant="caption" tone="muted">
              {file.said}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}

/** A file's mark by its kind: a picture, text, or any other file. */
function fileMark(mimeType: string) {
  const type = mimeType.toLowerCase();
  if (type.startsWith("image/")) return IconPhoto;
  if (type.startsWith("text/") || type === "application/json")
    return IconFileText;
  return IconFile;
}

/** Labelled lines, the label beside its value, as the web card's detail rows. */
function DetailRows({ lines }: { lines: readonly ApprovalLine[] }) {
  if (lines.length === 0) return null;
  return (
    <View className="gap-1">
      {lines.map((line) => (
        <View key={line.label} className="flex-row gap-3">
          <Text tone="muted" className="w-20 text-sm leading-5">
            {line.label}
          </Text>
          <Text className="flex-1 text-sm leading-5">{line.value}</Text>
        </View>
      ))}
    </View>
  );
}

/** A fence the command can't close: longer than any run of backticks in it. */
function fenceFor(text: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((run) => run[0].length),
  );
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * What an approval shows under its heading, wherever the phone draws one (the dock, a chat, a shared conversation,
 * Tasks and Inbox): the screenshots it would send, then its body as the web's card draws it (shared/approval-body.ts,
 * read by ./approval-words.ts `approvalCard`). One drawing for all of them, so no card leaves out what another shows:
 * the dock drew neither a change's rows nor the screenshots, and no card drew a share's files.
 *
 * - A change: its summary, each setting before over after, and who it reaches; a routine's Run now as values.
 * - A share: which message it edits, its words (instructions for another person's Bot on Show the instructions), and
 *   the files it sends.
 * - A command: the command, whole, as code.
 * - An app's action: where it goes and what it is called, then the words it writes.
 * - Anything else: its labelled lines.
 */
export function ApprovalLines({
  card,
  approvalId,
}: {
  card: ApprovalCard<ApprovalPicture>;
  /** The approval the screenshots are read from. */
  approvalId: string;
}) {
  const { body } = card;
  return (
    <View className="gap-2">
      <ApprovalPictures approvalId={approvalId} pictures={card.pictures} />
      {body.kind === "change" ? (
        <ChangeRows
          change={body.change}
          rows={body.rows}
          values={body.values}
        />
      ) : body.kind === "share" ? (
        <>
          <DetailRows lines={body.item} />
          {body.text ? (
            <ShareText text={body.text} forBot={body.forBot} />
          ) : null}
          <SharedFiles files={body.files} />
        </>
      ) : body.kind === "command" ? (
        <View accessibilityLabel="Command">
          <BotMarkdown
            size="card"
            text={`${fenceFor(body.command)}\n${body.command}\n${fenceFor(body.command)}`}
          />
        </View>
      ) : body.kind === "action" ? (
        <>
          <DetailRows lines={body.lines} />
          {body.message ? (
            <ShareText
              text={body.message}
              label={body.preview ? "Preview" : undefined}
            />
          ) : null}
        </>
      ) : body.kind === "details" ? (
        <DetailRows lines={body.lines} />
      ) : null}
    </View>
  );
}
