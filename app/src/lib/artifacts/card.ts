import { z } from "zod";

/**
 * What a chat card draws from: the artifact as an artifact tool's answer named it, the version that
 * call wrote or read. The card is pinned to this version, so a reopened conversation draws what was
 * made at that turn, not what the artifact has become since.
 */
export type ArtifactSnapshot = {
  id: string;
  title: string;
  kind: string;
  version: number;
  /** The artifact's link, as the answer gave it. */
  url?: string;
  /** What changed in this version, in the Bot's words, when it said (the call's `note`). */
  note?: string | null;
  /** For a restore, the version it brought back. */
  restoredFrom?: number | null;
};

/**
 * One artifact as the artifact tools answer it (shared/artifacts/tools.ts, `ArtifactRef`), read
 * leniently: a newer server may add fields.
 */
const artifactRef = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    kind: z.string().min(1),
    version: z.number().int().positive(),
    url: z.string().optional(),
  })
  .passthrough();

const answer = z
  .object({
    ok: z.literal(true).optional(),
    artifact: artifactRef,
    restoredFrom: z.number().int().positive().optional(),
  })
  .passthrough();

/**
 * The artifact an artifact tool's answer is about, or null when it isn't one: a refusal, a list, a
 * call still on its way. The answer arrives as text or as an object. `args` are the call's
 * arguments, for the note the Bot gave the version.
 */
export function artifactSnapshotOf(
  result: unknown,
  args?: unknown,
): ArtifactSnapshot | null {
  let value = result;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  const parsed = answer.safeParse(value);
  if (!parsed.success) return null;
  const { artifact } = parsed.data;
  const given =
    args && typeof args === "object" ? (args as { note?: unknown }) : {};
  return {
    id: artifact.id,
    title: artifact.title,
    kind: artifact.kind,
    version: artifact.version,
    ...(artifact.url ? { url: artifact.url } : {}),
    note:
      typeof given.note === "string" && given.note.trim() ? given.note : null,
    restoredFrom: parsed.data.restoredFrom ?? null,
  };
}
