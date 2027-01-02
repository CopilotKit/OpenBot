import type { FileItem } from "@openbot/shared/connector-results";
import { IconFile, IconFileText, IconFolder } from "@/components/icons";
import {
  CardRow,
  CardRows,
  ConnectorCardFrame,
  Details,
  keyed,
  shortWhen,
} from "./parts";

/**
 * Files and folders as Drive, OneDrive, Dropbox and Box list them: each one's kind, its name, when it
 * was last changed and whose it is. Folders first, as their lists put them.
 */
export function FilesCard({
  appId,
  appName,
  items,
  changed,
}: {
  appId: string;
  appName: string;
  items: readonly FileItem[];
  changed: boolean;
}) {
  const sorted = [...items].sort((a, b) => Number(b.folder) - Number(a.folder));
  return (
    <ConnectorCardFrame
      appId={appId}
      appName={appName}
      changed={changed}
      title={`${items.length} ${items.length === 1 ? "file" : "files"}`}
    >
      <CardRows>
        {keyed(sorted).map(([key, file]) => {
          const Icon = file.folder
            ? IconFolder
            : isDocument(file)
              ? IconFileText
              : IconFile;
          return (
            <CardRow
              className="items-center"
              href={file.link}
              key={key}
              name={file.folder ? `Folder ${file.name}` : file.name}
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <Icon aria-hidden className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {file.name}
                </span>
                <Details
                  parts={[
                    file.folder ? "Folder" : kindWords(file),
                    file.modified ? `Changed ${shortWhen(file.modified)}` : "",
                    file.owner,
                  ]}
                />
              </span>
            </CardRow>
          );
        })}
      </CardRows>
    </ConnectorCardFrame>
  );
}

/** What a file is, in words: Google's own kinds by name, else its extension. */
const KINDS: Readonly<Record<string, string>> = {
  "application/vnd.google-apps.document": "Google Doc",
  "application/vnd.google-apps.spreadsheet": "Google Sheet",
  "application/vnd.google-apps.presentation": "Google Slides",
  "application/vnd.google-apps.form": "Google Form",
  "application/pdf": "PDF",
};

function kindWords(file: FileItem): string {
  if (file.type && KINDS[file.type]) return KINDS[file.type] ?? "";
  const extension = /\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1];
  return extension ? extension.toUpperCase() : "";
}

function isDocument(file: FileItem): boolean {
  return Boolean(
    (file.type && /document|text|pdf|word/.test(file.type)) ||
      /\.(docx?|txt|md|pdf|rtf)$/i.test(file.name),
  );
}
