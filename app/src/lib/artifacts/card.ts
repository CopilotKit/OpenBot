import { z } from "zod";
import type { ArtifactKind } from "./types";

/**
 * What a chat card draws from: the artifact as it was when the Bot's tool answered. The card is
 * pinned to this version, so a reopened conversation draws what was made at that turn, not what the
 * artifact has become since.
 */
export type ArtifactSnapshot = {
  id: string;
  title: string;
  kind: ArtifactKind | string;
  version: number;
  /** What changed in this version, in the Bot's words, when it said. */
  note?: string | null;
  /** A short excerpt of the content, for the card's preview when there is one. */
  excerpt?: string | null;
};

const snapshot = z.object({
  id: z.string().min(1),
  title: z.string(),
  kind: z.string().min(1),
  version: z.number().int().positive(),
  note: z.string().nullish(),
  excerpt: z.string().nullish(),
});

/** The fields as the artifact tools write them on a result: `{ artifact: { id, ..., version } }`. */
const toolResult = z.object({
  artifact: z
    .object({
      id: z.string().min(1),
      title: z.string(),
      kind: z.string().min(1),
      version: z.number().int().positive().optional(),
      latestVersion: z.number().int().positive().optional(),
    })
    .passthrough(),
  version: z
    .object({
      version: z.number().int().positive(),
      note: z.string().nullish(),
    })
    .partial()
    .nullish(),
  note: z.string().nullish(),
  excerpt: z.string().nullish(),
});

/**
 * The artifact a tool result is about, or null when it isn't one (a refusal, a result still on
 * its way, a list). Read leniently: a result arrives as text or as an object, and a newer server
 * may add fields.
 */
export function artifactSnapshotOf(result: unknown): ArtifactSnapshot | null {
  let value = result;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  const flat = snapshot.safeParse(value);
  if (flat.success) return flat.data;
  const wrapped = toolResult.safeParse(value);
  if (!wrapped.success) return null;
  const { artifact } = wrapped.data;
  const version =
    wrapped.data.version?.version ?? artifact.version ?? artifact.latestVersion;
  if (version === undefined) return null;
  return {
    id: artifact.id,
    title: artifact.title,
    kind: artifact.kind,
    version,
    note: wrapped.data.version?.note ?? wrapped.data.note ?? null,
    excerpt: wrapped.data.excerpt ?? null,
  };
}
