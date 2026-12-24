import {
  parseArtifactContent,
  TYPED_ARTIFACT_KINDS,
  type TypedArtifactKind,
} from "@openbot/shared/artifacts/kinds";
import type { ReactNode } from "react";
import {
  ArtifactKindView,
  type ArtifactKindViewProps,
} from "@/components/artifacts/kinds";
import { getDownloadArtifactAssetUrl } from "@/lib/api/generated/artifacts/artifacts";
import { organizationId } from "@/lib/api/request";
import type { SourceFile } from "@/lib/artifacts/source";
import { BotMarkdown } from "@/lib/markdown";
import { PageFrame } from "./page-frame";

/**
 * One version of an artifact, drawn as what it is: a typed kind with the kinds' own renderers
 * (`ArtifactKindView`), its `asset:` images read from the artifact's files; a page in its sandbox.
 * A kind this app doesn't know yet (from a newer server) is shown as its source, which is always
 * readable.
 */
export function ArtifactPreview({
  artifactId,
  kind,
  content,
  contentUrl,
  conversationId,
  version,
  title,
  files,
  mode = "view",
  collaborate = false,
}: {
  /** Somebody signed in to the organization: a page may ask them for its capabilities. */
  collaborate?: boolean;
  /** `thumbnail`: the kinds' own small still picture, for a card or a list. */
  mode?: "view" | "thumbnail";
  artifactId?: string;
  kind: string;
  content: unknown;
  /** A page's address on the artifacts host, from the version read (its `contentUrl`). */
  contentUrl?: string | null;
  /** The conversation the artifact was made in, for a page's Try fixing. */
  conversationId?: string | null;
  version: number;
  title: string;
  /** The version's source, for a kind with no renderer. */
  files: readonly SourceFile[];
}): ReactNode {
  if ((TYPED_ARTIFACT_KINDS as readonly string[]).includes(kind)) {
    const typed = kind as TypedArtifactKind;
    const parsed = parseArtifactContent(typed, content);
    // Every saved version passed the same check; one that doesn't is shown as its source, but
    // never as a card's small picture, where a code block would be a wall of JSON cut off at the edge.
    if (!parsed.ok)
      return mode === "thumbnail" ? null : <SourceView files={files} />;
    const org = organizationId();
    return (
      <div
        className={mode === "thumbnail" ? "h-full min-w-0" : "min-w-0"}
        data-slot={`artifact-${typed}`}
      >
        <ArtifactKindView
          {...({
            kind: typed,
            content: parsed.content,
            mode,
          } as ArtifactKindViewProps)}
          resolveAsset={
            artifactId
              ? (sha256) => getDownloadArtifactAssetUrl(org, artifactId, sha256)
              : undefined
          }
        />
      </div>
    );
  }
  switch (kind) {
    case "page":
      return artifactId ? (
        <PageFrame
          artifactId={artifactId}
          collaborate={collaborate}
          contentUrl={contentUrl}
          conversationId={conversationId}
          title={title}
          version={version}
        />
      ) : null;
    default:
      return <SourceView files={files} />;
  }
}

/** A fence longer than any run of backticks in the text, so the code can't close it early. */
function fenced(file: SourceFile): string {
  const longest = Math.max(
    2,
    ...(file.text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  return `${fence}${file.language}\n${file.text}\n${fence}`;
}

/**
 * What a version is written in, file by file, in the conversation's own code blocks: the same
 * highlighting and Copy button a Bot's code has in a reply.
 */
export function SourceView({ files }: { files: readonly SourceFile[] }) {
  return (
    <div className="flex flex-col gap-4 p-4" data-slot="artifact-source">
      {files.map((file) => (
        <section aria-label={file.name} key={file.name} className="min-w-0">
          {files.length > 1 ? (
            <h3 className="mb-1.5 font-mono text-muted-foreground text-xs">
              {file.name}
            </h3>
          ) : null}
          <div className="min-w-0 text-sm">
            <BotMarkdown>{fenced(file)}</BotMarkdown>
          </div>
        </section>
      ))}
    </div>
  );
}
