import { useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import {
  FilesSections,
  FoundFiles,
  NoFilesYet,
} from "@/components/channels/conversation-files";
import { FileViewer, type ViewedFile } from "@/components/channels/file-viewer";
import { IconFiles, IconSearch } from "@/components/icons";
import type { ConversationFileItem } from "@/lib/api/generated/model";
import { filesSections } from "@/lib/channels/conversation-files";
import { showInChat } from "@/lib/channels/show-in-chat";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/** The items of a `list_conversation_files` answer: the API's page, read tolerantly. */
export function conversationFilesOf(
  output: Record<string, unknown> | null,
): ConversationFileItem[] {
  const items = output?.items;
  if (!Array.isArray(items)) return [];
  return items.filter(
    (item): item is ConversationFileItem =>
      !!item &&
      typeof item === "object" &&
      typeof (item as { id?: unknown }).id === "string" &&
      typeof (item as { kind?: unknown }).kind === "string",
  );
}

/**
 * `list_conversation_files`: a conversation's files, artifacts, links and the sites its Bots read, as
 * a Bot looked them up (read-only). Drawn as the conversation's own Files and links panel draws them,
 * from the tool's answer alone, so a reload draws the same card: the same sections, each item opening
 * as it does there (a file in the viewer, an artifact beside the conversation, a link in a new tab),
 * and Show in chat where the list is this conversation's.
 *
 * Asked with `name`, it found files and artifacts by name across every conversation the person is
 * in: the card says the words, how many it found, and each row the conversation it is in, its Show in
 * chat going there.
 *
 * The same for a built-in Bot and a connected one: any Bot that calls OpenBot's tool gets this card.
 */
export function ListConversationFilesCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const navigate = useNavigate();
  const { channelId } = useParams({ strict: false }) as {
    channelId?: string;
  };
  const [viewing, setViewing] = useState<ViewedFile | null>(null);
  const other =
    typeof args.conversation === "string" && args.conversation.trim()
      ? args.conversation.trim()
      : null;
  const items = conversationFilesOf(output);
  const name =
    typeof args.name === "string" && args.name.trim() ? args.name.trim() : null;
  const openArtifact = (id: string) =>
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        artifact: id,
        artifactVersion: undefined,
        settings: undefined,
        watch: undefined,
        details: undefined,
        canvas: undefined,
        files: undefined,
      }),
    } as never);
  const viewer = viewing ? (
    <FileViewer
      file={viewing}
      onOpenChange={(next) => {
        if (!next) setViewing(null);
      }}
      open
    />
  ) : null;
  if (name !== null) {
    const found = items.length;
    const more = typeof output?.nextCursor === "string";
    return (
      <SettingsReadCard
        icon={IconSearch}
        state={state}
        title={
          state === "running"
            ? `Looking for “${name}”`
            : `Files and artifacts named “${name}”`
        }
        {...(state === "done"
          ? {
              caption:
                found === 0
                  ? "None in your conversations."
                  : `${more ? "The newest " : ""}${found} found in your conversations.`,
            }
          : {})}
        {...(reason ? { reason } : {})}
      >
        {found === 0 ? null : (
          <FoundFiles
            actions={{
              openArtifact,
              openFile: setViewing,
              // Another conversation: go there, and its transcript takes the person to the place.
              showInConversation: (conversationId, place) => {
                showInChat(conversationId, place);
                void navigate({
                  to: "/channel/$channelId",
                  params: { channelId: conversationId },
                });
              },
            }}
            className="-mx-2"
            items={items}
          />
        )}
        {viewer}
      </SettingsReadCard>
    );
  }
  const sections = filesSections(items);
  const count =
    sections.made.length +
    sections.uploads.length +
    sections.links.length +
    sections.sources.length;
  const more = typeof output?.nextCursor === "string";
  const title =
    state === "running" ? "Looking through files and links" : "Files and links";
  const caption =
    state !== "done"
      ? undefined
      : `${count === 0 ? "Nothing yet" : `${more ? "The newest " : ""}${count} ${count === 1 ? "item" : "items"}`} ${other ? `in “${other}”` : "in this conversation"}.`;
  return (
    <SettingsReadCard
      icon={IconFiles}
      state={state}
      title={title}
      {...(caption ? { caption } : {})}
      {...(reason ? { reason } : {})}
    >
      {count === 0 ? (
        <NoFilesYet />
      ) : (
        <FilesSections
          actions={{
            openArtifact,
            openFile: setViewing,
            // Only where the list is this conversation's: another's items aren't in this transcript.
            ...(other === null && channelId !== undefined
              ? {
                  showInChat: (place) => showInChat(channelId, place),
                }
              : {}),
          }}
          className="-mx-2"
          // No larger card inside this card: a card on a card is a level the system doesn't have.
          compact
          sections={sections}
        />
      )}
      {viewer}
    </SettingsReadCard>
  );
}
