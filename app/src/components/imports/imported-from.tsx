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

/** The label over an imported conversation, with when it was last brought in on hover. */
export function ImportedFromBadge({
  importedFrom,
}: {
  importedFrom: ConversationImportedFrom;
}) {
  return (
    <Badge
      className="shrink-0"
      data-slot="imported-from"
      title={`Last brought in ${importDate(importedFrom.importedAt)}`}
      variant="muted"
    >
      <IconDownload data-icon="inline-start" />
      {importedFromSaid(importedFrom)}
    </Badge>
  );
}
