/**
 * The Intelligence upgrade manifest: what a desired state's `releaseManifest` holds for an install
 * whose product is Intelligence (design "Intelligence platform: managed updates", 2.5 and 5). The
 * same fields and meaning as OpenBot's release manifest (release-manifest.ts) for the database and
 * the upgrade policy, plus the capabilities this Intelligence release provides to products on it.
 *
 * `compatibility.database.to` is the name of the last migration the release applies: once it has
 * migrated, Intelligence's internal status reports it as `lastAppliedMigration`, which is how the
 * agent verifies the upgrade (`intelligenceIdentityMatches`).
 */
import { z } from "zod";

const text = z
  .string()
  .min(1)
  .max(512)
  .regex(/^\S(?:.*\S)?$/);
const version = z
  .string()
  .max(128)
  .regex(/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
const unique = (values: string[]) => new Set(values).size === values.length;

export const IntelligenceManifest = z.strictObject({
  schemaVersion: z.literal(1),
  product: z.literal("intelligence"),
  version,
  compatibility: z.strictObject({
    database: z.strictObject({
      from: z.array(text).refine(unique, "duplicate values"),
      to: text,
      rollbackCompatible: z.boolean(),
    }),
  }),
  upgrade: z.strictObject({
    fromVersions: z.array(version).refine(unique, "duplicate values"),
    requiresDowntime: z.boolean(),
    recovery: z.enum(["restart-previous", "restore-backup"]),
  }),
  capabilities: z.array(text).max(256).refine(unique, "duplicate values"),
  /** Published with the release (image digests and the like); not read by the agent. */
  artifacts: z.record(z.string(), z.unknown()).optional(),
});
export type IntelligenceManifest = z.infer<typeof IntelligenceManifest>;

export function parseIntelligenceManifest(input: unknown) {
  return IntelligenceManifest.parse(input);
}

/** Whether a running Intelligence is this release, migrated. */
export function intelligenceIdentityMatches(
  status: { version: string; lastAppliedMigration: string | null },
  manifest: IntelligenceManifest,
) {
  return (
    status.version.replace(/^v/, "") === manifest.version.replace(/^v/, "") &&
    status.lastAppliedMigration === manifest.compatibility.database.to
  );
}

/** Whether an upgrade from `current` to `candidate` changes the database or needs a fresh backup. */
export function intelligenceNeedsBackup(
  current: IntelligenceManifest | null,
  candidate: IntelligenceManifest,
) {
  return (
    candidate.upgrade.recovery === "restore-backup" ||
    current === null ||
    current.compatibility.database.to !== candidate.compatibility.database.to
  );
}

/**
 * Whether the policy allows the move: the candidate names the current version among its upgrade
 * paths, and its database accepts the current schema. Reasons for every refusal.
 */
export function planIntelligenceUpgrade(
  current: IntelligenceManifest,
  candidate: IntelligenceManifest,
) {
  const reasons: string[] = [];
  const bare = (value: string) => value.replace(/^v/, "");
  if (!candidate.upgrade.fromVersions.map(bare).includes(bare(current.version)))
    reasons.push(
      `${candidate.version} does not upgrade from ${current.version}`,
    );
  if (
    current.compatibility.database.to !== candidate.compatibility.database.to &&
    !candidate.compatibility.database.from.includes(
      current.compatibility.database.to,
    )
  )
    reasons.push(
      `${candidate.version} does not migrate from database ${current.compatibility.database.to}`,
    );
  return { allowed: reasons.length === 0, reasons };
}
