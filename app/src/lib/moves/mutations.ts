import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type { Import } from "@/lib/api/generated/model";
import {
  applyImport,
  createImport,
  getImport,
  getImportVerification,
} from "@/lib/api/generated/moving-to-openbot-cloud/moving-to-openbot-cloud";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { askAgainWhileNotNow } from "@/lib/failure-wait";
import { inBackground } from "@/lib/in-background";
import { belongsToOrganization } from "@/query-client";

const FALLBACK = "Couldn't move your Bots. Try again.";
const UNCHECKED = "Not everything arrived here. Try again.";

/** How often a move is read while OpenBot Cloud carries it out. */
const READ_EVERY_MS = 1_000;

/**
 * A move that started and then stopped, in the server's sentence. It carries the import, so trying
 * again goes on with that one: applying a failed import goes on from where it stopped.
 */
export class MoveStopped extends Error {
  readonly importId: string;
  constructor(message: string, importId: string) {
    super(message);
    this.name = "MoveStopped";
    this.importId = importId;
  }
}

/** What moving the person's Bots here needs. */
export type MoveHereInput = {
  /** The organization the Bots are in now. */
  fromOrganizationId: string;
  /** The move to go on with, when trying again after one stopped (`MoveStopped`). */
  importId?: string;
};

function wait(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** Read the move until OpenBot Cloud says it is imported or failed. A status not known reads as importing. */
async function untilFinished(here: string, move: Import): Promise<Import> {
  let now = move;
  while (now.status !== "imported" && now.status !== "failed") {
    await wait(READ_EVERY_MS);
    // A read refused "not now" (a 429, an outage) is waited out and asked again, as every read is,
    // never taken as the move stopping (lib/failure-wait.ts).
    now = await askAgainWhileNotNow(
      () => getImport(here, move.id, undefined, { fallback: FALLBACK }),
      { firstMs: READ_EVERY_MS },
    );
  }
  return now;
}

/**
 * The moves this page is carrying out, by what they are (`here` and the organization moved from, or
 * `here` and the import), so a second start while one runs follows that one. A press that lands
 * before the button has drawn itself disabled, or a running move joined after a reload while this
 * page also asked for it, never starts a second move.
 */
const underway = new Map<string, Promise<Import>>();

/** The move already underway as `key`, or `start` carried out as it. */
function once(key: string, start: () => Promise<Import>): Promise<Import> {
  const running = underway.get(key);
  if (running) return running;
  const run = start();
  underway.set(key, run);
  const done = () => {
    if (underway.get(key) === run) underway.delete(key);
  };
  run.then(done, done);
  return run;
}

/** Apply the import, read it until it finishes, and check everything arrived. */
async function carryOut(here: string, importId: string): Promise<Import> {
  try {
    // Applying a move that is already running changes nothing and answers where it stands.
    const applied = await applyImport(
      here,
      importId,
      { "Idempotency-Key": idempotencyKey() },
      { fallback: FALLBACK },
    );
    const done = await untilFinished(here, applied);
    if (done.status === "failed")
      throw new MoveStopped(done.error ?? FALLBACK, done.id);
    const check = await getImportVerification(here, done.id, undefined, {
      fallback: FALLBACK,
    });
    if (!check.matches) throw new MoveStopped(UNCHECKED, done.id);
    return done;
  } catch (error) {
    if (error instanceof MoveStopped) throw error;
    // A move that isn't there any more is started afresh on trying again.
    if (error instanceof ClientError && error.code === "IMPORT_NOT_FOUND")
      throw error;
    // Once it has started, trying again goes on with this move, whatever stopped it.
    throw new MoveStopped(
      error instanceof Error ? error.message : FALLBACK,
      importId,
    );
  }
}

/**
 * Move the person's own Bots, with everything that is theirs, from another of their organizations
 * into the one they work in (createImport with fromOrganizationId). OpenBot Cloud packs them up
 * there, brings them in here, checks them, and only then removes them from there. Done only once
 * the check here says everything arrived.
 *
 * With `importId` it goes on with that move: one that stopped, or one already running (applying it
 * again changes nothing), which it reads until it finishes. Started again while a move from the same
 * organization is underway on this page, it follows that move and starts nothing. A start that
 * OpenBot Cloud answers with a move already running here is that same move.
 *
 * A refusal is the server's own sentence: an organization that doesn't let them use Bots answers
 * MOVE_NOT_ALLOWED before anything moves. A move that stops says why in `MoveStopped`.
 *
 * Bots, conversations, routines, skills and the moves themselves all changed, whether it finished
 * or stopped part of the way, so everything of this organization's is read again either way. Not
 * what is the same in every organization (the person's organizations, what the deployment can do,
 * deleting their account: `belongsToOrganization`), which a move does not touch.
 */
export function moveHereMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      fromOrganizationId,
      importId,
    }: MoveHereInput): Promise<Import> => {
      const here = organizationId();
      return once(`${here} from ${fromOrganizationId}`, async () => {
        const started = importId
          ? { id: importId }
          : await createImport(
              here,
              { "Idempotency-Key": idempotencyKey() },
              { fromOrganizationId },
              { fallback: FALLBACK },
            );
        return once(`${here} import ${started.id}`, () =>
          carryOut(here, started.id),
        );
      });
    },
    // Behind the screen: the move is done (or stopped) when the server says so, which is its answer.
    onSettled: () =>
      inBackground(
        queryClient.invalidateQueries({
          predicate: (query) => belongsToOrganization(query.queryKey),
        }),
      ),
  });
}
