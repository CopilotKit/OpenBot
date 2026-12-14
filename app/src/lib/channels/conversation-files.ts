import { infiniteQueryOptions, type QueryClient } from "@tanstack/react-query";
import { attachmentUrl as storedAttachmentUrl } from "@openbot/shared/attachments";
import { listConversationFiles } from "@/lib/api/generated/conversations/conversations";
import type {
  ConversationFileItem,
  ConversationFileOfArtifact,
  ConversationFileOfFile,
  ConversationFileOfLink,
  ConversationFileOfSource,
  ConversationFilePage,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/** One conversation's Files and links, under the channels' keys so a refresh of them reaches it. */
export function conversationFilesKey(conversationId: string) {
  return ["channels", "files", conversationId] as const;
}

/** How many items one page asks for. The server's own default. */
export const CONVERSATION_FILES_PAGE = 50;

/**
 * A conversation's files, artifacts, links and the sites its Bots read, newest first, a page at a
 * time (listConversationFiles). Read when Files and links opens, and again when a Bot's turn ends or
 * the person sends files (`refreshConversationFiles`).
 */
export function conversationFilesQueryOptions(conversationId: string) {
  return infiniteQueryOptions({
    queryKey: conversationFilesKey(conversationId),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<ConversationFilePage> =>
      listConversationFiles(
        organizationId(),
        conversationId,
        {
          limit: CONVERSATION_FILES_PAGE,
          ...(pageParam ? { cursor: pageParam as string } : {}),
        },
        {
          signal,
          fallback: "Couldn't load this conversation's files and links.",
        },
      ),
    getNextPageParam: (page: ConversationFilePage) =>
      page.nextCursor ?? undefined,
  });
}

/** Read the conversation's Files and links again, where they are held. */
export function refreshConversationFiles(
  queryClient: QueryClient | undefined,
  conversationId: string,
): void {
  void queryClient?.invalidateQueries({
    queryKey: conversationFilesKey(conversationId),
  });
}

/** An item of each kind the app knows, with the part that says what it is. */
export type FileItem = ConversationFileItem & { file: ConversationFileOfFile };
export type ArtifactItem = ConversationFileItem & {
  artifact: ConversationFileOfArtifact;
};
export type LinkItem = ConversationFileItem & { link: ConversationFileOfLink };
export type SourceItem = ConversationFileItem & {
  source: ConversationFileOfSource;
};
export type MadeItem = FileItem | ArtifactItem;

/**
 * The panel's sections, in Claude's order: what was made in the chat (Claude's Outputs: the Bots'
 * artifacts and files), the person's uploads, the links said, and the sites the Bots read (Claude's
 * "Used in this session"). Each newest first, as the server sent them. A kind this app doesn't know,
 * or an item missing the part its kind names, is left out (a tolerant reader).
 */
export type FilesSections = {
  made: MadeItem[];
  uploads: FileItem[];
  links: LinkItem[];
  sources: SourceItem[];
};

export function filesSections(
  items: readonly ConversationFileItem[],
): FilesSections {
  const sections: FilesSections = {
    made: [],
    uploads: [],
    links: [],
    sources: [],
  };
  const seen = new Set<string>();
  for (const item of items) {
    // A page read again while the list grew can repeat an item at its edge.
    if (seen.has(`${item.kind}:${item.id}`)) continue;
    seen.add(`${item.kind}:${item.id}`);
    if (item.kind === "file" && item.file) {
      const file = item as FileItem;
      if (item.file.producer === "person") sections.uploads.push(file);
      else sections.made.push(file);
    } else if (item.kind === "artifact" && item.artifact) {
      sections.made.push(item as ArtifactItem);
    } else if (item.kind === "link" && item.link) {
      sections.links.push(item as LinkItem);
    } else if (item.kind === "source" && item.source) {
      sections.sources.push(item as SourceItem);
    }
  }
  return sections;
}

/** Whether there is nothing to list at all. */
export function noFiles(sections: FilesSections): boolean {
  return (
    sections.made.length +
      sections.uploads.length +
      sections.links.length +
      sections.sources.length ===
    0
  );
}

/** A file as the in-app viewer opens it: read from this server's own attachment address. */
export function viewedFileOf(file: ConversationFileOfFile) {
  return {
    name: file.name,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    url: storedAttachmentUrl(file.attachmentId),
  };
}

/** Only web addresses are opened: a link the server kept is http or https, and nothing else is. */
export function openableUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}
