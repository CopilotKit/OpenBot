/**
 * A SET UPGRADE (design "Intelligence platform: managed updates for the whole install", 2.5): one
 * Intelligence release and the products installed on it, each its own Helm release, moved to a set
 * the Control Plane checked as compatible.
 *
 * Flux's `dependsOn` only checks that the dependency HelmRelease is Ready, and an Intelligence still
 * Ready at the old version satisfies it. So the agent orders the set itself:
 *
 *   1. its own upgrade (done before this runs, by the caller, as for one release);
 *   2. ONE backup covering every member whose database changes or whose recovery is a restore;
 *   3. every product's HelmRelease suspended, its OCIRepository left at its old digest;
 *   4. Intelligence repinned, and waited for until it reports the target version and migration;
 *   5. only then each product repinned and resumed, in order.
 *
 * NOTHING ROLLS BACK. A member that fails stays failed: the set goes to `recovery-required`, no
 * further member is touched, and the products still held stay suspended at their old digests (their
 * old release keeps running), for a person to recover by each member's declared `recovery`.
 */

export type SetMember = {
  /** The member's name in logs and the journal: `intelligence`, `openbot`, ... */
  name: string;
  /** The chart digest the set moves it to. */
  digest: string;
  /** Whether its database changes, or its recovery is restoring a backup: it needs the backup. */
  needsBackup: boolean;
};

export type SetPhase =
  | "backing-up"
  | "holding"
  | "promoting-platform"
  | "promoting-products"
  | "accepted"
  | "recovery-required";

export type SetJournal = {
  phase: SetPhase;
  /** The members moved so far, in order. */
  moved: string[];
  /** The products held (suspended at their old digest) and not yet released. */
  held: string[];
  backupReference: string;
  error?: string;
};

/** What a set upgrade does to the cluster; the agent gives it Flux and its Jobs, a test a recorder. */
export interface SetSteps {
  /** One backup Job covering every database named. Returns its reference. */
  backup(databases: string[]): Promise<string>;
  /** Suspends the product's HelmRelease, leaving its source at its current digest. */
  hold(product: string): Promise<void>;
  /** Repins Intelligence and waits for Flux to apply it. */
  pinPlatform(digest: string): Promise<void>;
  /** Waits until Intelligence's internal status reports the target version and migration. */
  awaitPlatform(): Promise<void>;
  /** Repins the product to `digest`, resumes its HelmRelease and waits for Flux to apply it. */
  release(product: string, digest: string): Promise<void>;
  save(journal: SetJournal): Promise<void>;
  log(message: string, fields?: Record<string, unknown>): void;
}

export async function runSetUpgrade(
  set: { platform: SetMember; products: SetMember[]; version: string },
  steps: SetSteps,
): Promise<SetJournal> {
  const members = [set.platform, ...set.products];
  const journal: SetJournal = {
    phase: "backing-up",
    moved: [],
    held: [],
    backupReference: "none",
  };
  const fail = async (error: unknown, member: string) => {
    journal.phase = "recovery-required";
    journal.error = `${member}: ${error instanceof Error ? error.message : String(error)}`;
    await steps.save(journal);
    steps.log("recovery-required", {
      version: set.version,
      member,
      reason: journal.error,
      moved: journal.moved,
      held: journal.held,
      backup: journal.backupReference,
    });
    throw new Error(journal.error);
  };

  const databases = members.filter((m) => m.needsBackup).map((m) => m.name);
  if (databases.length > 0) {
    await steps.save(journal);
    steps.log("backup started", { version: set.version, databases });
    try {
      journal.backupReference = await steps.backup(databases);
    } catch (error) {
      return fail(error, "backup");
    }
    steps.log("backup done", {
      version: set.version,
      databases,
      reference: journal.backupReference,
    });
  }

  journal.phase = "holding";
  await steps.save(journal);
  for (const product of set.products) {
    try {
      await steps.hold(product.name);
    } catch (error) {
      return fail(error, product.name);
    }
    journal.held.push(product.name);
    await steps.save(journal);
    steps.log("pin held: product suspended at its old digest", {
      version: set.version,
      product: product.name,
    });
  }

  journal.phase = "promoting-platform";
  await steps.save(journal);
  try {
    await steps.pinPlatform(set.platform.digest);
    steps.log("pinned Intelligence", {
      version: set.version,
      digest: set.platform.digest,
    });
    await steps.awaitPlatform();
  } catch (error) {
    return fail(error, set.platform.name);
  }
  journal.moved.push(set.platform.name);
  steps.log("Intelligence promotion check passed", { version: set.version });

  journal.phase = "promoting-products";
  await steps.save(journal);
  for (const product of set.products) {
    try {
      await steps.release(product.name, product.digest);
    } catch (error) {
      return fail(error, product.name);
    }
    journal.held = journal.held.filter((name) => name !== product.name);
    journal.moved.push(product.name);
    await steps.save(journal);
    steps.log("pin released: product resumed at the set's digest", {
      version: set.version,
      product: product.name,
      digest: product.digest,
    });
  }

  journal.phase = "accepted";
  await steps.save(journal);
  steps.log("set accepted", { version: set.version, moved: journal.moved });
  return journal;
}
