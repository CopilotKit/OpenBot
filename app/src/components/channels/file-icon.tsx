import {
  IconCode,
  IconDatabase,
  IconFile,
  IconFileText,
  IconFileTypeCsv,
  IconFileTypeDocx,
  IconFileTypeHtml,
  IconFileTypePdf,
  IconFileTypePpt,
  IconFileTypeXls,
  IconGitCompare,
  IconJson,
  IconMarkdown,
  IconPhoto,
  IconTable,
  type Icon,
} from "@/components/icons";
import {
  type AcceptedFileType,
  mediaTypeOf,
} from "@openbot/shared/attachments";

/**
 * The icon for each kind of file OpenBot takes, keyed by the one list of them
 * (`ACCEPTED_FILE_TYPES` in shared/attachments.ts). Typed as a record over every type on that list,
 * so a type added there does not build until it has an icon here.
 */
export const FILE_TYPE_ICONS = {
  "image/png": IconPhoto,
  "image/jpeg": IconPhoto,
  "image/gif": IconPhoto,
  "image/webp": IconPhoto,
  "application/pdf": IconFileTypePdf,
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    IconFileTypeDocx,
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    IconFileTypeXls,
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    IconFileTypePpt,
  "text/plain": IconFileText,
  "text/markdown": IconMarkdown,
  "text/csv": IconFileTypeCsv,
  "application/json": IconJson,
  "text/html": IconFileTypeHtml,
  "text/x-diff": IconGitCompare,
  "text/tab-separated-values": IconTable,
  "text/yaml": IconCode,
  "application/toml": IconCode,
  "application/x-sql": IconDatabase,
  "text/x-python": IconCode,
  "application/typescript": IconCode,
  "text/x-golang": IconCode,
  "text/x-rust": IconCode,
  "text/x-java-source": IconCode,
  "text/x-ruby": IconCode,
  "text/x-c": IconCode,
  "text/x-c++": IconCode,
  "text/x-csharp": IconCode,
  "text/x-php": IconCode,
  "application/x-sh": IconCode,
} as const satisfies Record<AcceptedFileType["mimeType"], Icon>;

/** A file's icon by the type the server found in it; the plain file icon for a type not known. */
export function FileTypeIcon({
  mimeType,
  className,
}: {
  mimeType: string | undefined;
  className?: string;
}) {
  const type = mediaTypeOf(mimeType ?? "");
  const Icon =
    type in FILE_TYPE_ICONS
      ? FILE_TYPE_ICONS[type as keyof typeof FILE_TYPE_ICONS]
      : IconFile;
  return <Icon aria-hidden className={className} />;
}
