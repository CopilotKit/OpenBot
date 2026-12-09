import { IconDownload } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import type { ConversationImportedFrom } from "@/lib/api/generated/model";
import { importDate } from "@/lib/imports/words";

/**
 * WHERE AN IMPORTED CONVERSATION CAME FROM, as Gemini marks an imported chat: on its row in the
 * conversations list, a small import glyph (its words for a screen reader and on hover), and over
 * the conversation itself, "Imported from ChatGPT". A conversation started in OpenBot has neither.
 */

/** "Imported from ChatGPT". */
export function importedFromSaid(
  importedFrom: Pick<ConversationImportedFrom, "sourceName">,
): string {
  return `Imported from ${importedFrom.sourceName}`;
}

/** The small mark on a conversation's row in the list. */
export function ImportedFromMark({
  importedFrom,
}: {
  importedFrom: Pick<ConversationImportedFrom, "sourceName">;
}) {
  const said = importedFromSaid(importedFrom);
  return (
    <span
      className="flex shrink-0 items-center text-muted-foreground"
      data-slot="imported-from"
      title={said}
    >
      <IconDownload aria-hidden="true" className="size-3" />
      <span className="sr-only">{said}</span>
    </span>
  );
}

/**
 * The label over an imported conversation, with when it was last brought in on hover. In a narrow
 * conversation (the `conversation-header` container under 32rem) it is its icon alone, so the
 * conversation's name is shown whole; its words stay its accessible name and its tooltip.
 */
export function ImportedFromBadge({
  importedFrom,
}: {
  importedFrom: ConversationImportedFrom;
}) {
  const said = importedFromSaid(importedFrom);
  return (
    <Badge
      className="shrink-0 @max-lg/conversation-header:w-5 @max-lg/conversation-header:px-0!"
      data-slot="imported-from"
      title={`${said}. Last brought in ${importDate(importedFrom.importedAt)}.`}
      variant="muted"
    >
      <IconDownload aria-hidden="true" data-icon="inline-start" />
      <span className="@max-lg/conversation-header:sr-only">{said}</span>
    </Badge>
  );
}
