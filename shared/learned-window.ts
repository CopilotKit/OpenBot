/**
 * THE WINDOW A PROVIDER SAID A MODEL HAS, REMEMBERED FOR THAT MODEL.
 *
 * The catalogue knows the window of most models a person picks, from the provider's own listing.
 * It doesn't know a model behind someone's own address (llama.cpp, vLLM, LM Studio, a LiteLLM
 * proxy). Without it, every run started at the 100,000-token guess, and on a 32,768-token model
 * every step was refused before it was made to fit.
 *
 * A provider's refusal names the limit (context-overflow.ts), so the limit is remembered for the
 * model it refused, and every later run on that model starts inside it, the way Claude Code
 * compacts at a window it is given for a model it doesn't know (code.claude.com, Model
 * configuration, "Correct the window for a gateway or custom model ID"). Likewise the answer's
 * budget a provider capped.
 *
 * A limit that belongs to an account, not the model (Groq's tokens per minute), is remembered only
 * for that account (`account` in {@link modelKey}): another account on a higher tier must not start
 * inside the free tier's limit.
 *
 * Kept in the memory of the process that read the refusal, for the most recent models only: a
 * server that restarts, or another server, learns it again from one refusal, which it now recovers
 * from rather than fails on. Never more than the provider said: a later, smaller limit wins.
 */

import type { Overflow } from "./context-overflow";

export type Learned = {
  /** The most tokens a request may carry, as the provider said it. */
  window?: number;
  /** The largest answer budget the provider takes. */
  outputBudget?: number;
};

const MOST_MODELS = 500;
const learned = new Map<string, Learned>();

/**
 * The key a model is remembered by: where it is served (the provider, or the address a person gave
 * it) and its id, and for an account's own limits the account too (a short hash of its key, never
 * the key: {@link accountOf}).
 */
export function modelKey(
  where: string | undefined,
  model: string,
  account?: string,
): string {
  const base = `${(where ?? "").trim().toLowerCase()}|${model.trim()}`;
  return account ? `${base}|${account}` : base;
}

/**
 * A short, one-way name for an account from its credential, so a limit that is the account's own is
 * kept apart from other accounts' without the credential ever being kept. FNV-1a, 32 bits: enough
 * to tell a few accounts apart in one process, and nothing anyone can read a key back from.
 */
export function accountOf(credential: string | undefined): string | undefined {
  if (!credential) return undefined;
  let hash = 0x811c9dc5;
  for (let at = 0; at < credential.length; at += 1) {
    hash ^= credential.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** What has been learned about this model, if anything. */
export function learnedFor(key: string): Learned | undefined {
  return learned.get(key);
}

/** Remember what a provider said about this model: the smaller of what is known and what it said. */
export function learn(key: string, said: Learned): Learned {
  const was = learned.get(key) ?? {};
  const next: Learned = { ...was };
  if (said.window !== undefined && said.window > 0)
    next.window =
      was.window === undefined
        ? said.window
        : Math.min(was.window, said.window);
  if (said.outputBudget !== undefined && said.outputBudget > 0)
    next.outputBudget =
      was.outputBudget === undefined
        ? said.outputBudget
        : Math.min(was.outputBudget, said.outputBudget);
  learned.delete(key);
  learned.set(key, next);
  while (learned.size > MOST_MODELS) {
    const oldest = learned.keys().next().value;
    if (oldest === undefined) break;
    learned.delete(oldest);
  }
  return next;
}

/** The window to use: the smallest of what the catalogue says and what the provider said. */
export function windowFor(
  key: string,
  listed: number | undefined,
): number | undefined {
  const said = learned.get(key)?.window;
  if (said === undefined) return listed;
  return listed === undefined ? said : Math.min(listed, said);
}

/** Which model, served where, with which credential: what a run knows of its own model. */
export type ModelAt = {
  /** The provider, or the address a person gave the model. */
  where: string | undefined;
  model: string;
  /** The credential the run calls with, for limits that are the account's own. Never kept. */
  credential?: string | undefined;
};

/**
 * Remember what a refusal said: a model's window for the model, and a capped answer budget for the
 * model, or for the account where the cap is its tokens per minute. An account's own limit on what
 * one request carries (Groq's TPM) is not remembered as a window: no room made can fit it, and the
 * engine says so at once (`roomAfter`).
 */
export function learnFrom(at: ModelAt, overflow: Overflow): void {
  const model = modelKey(at.where, at.model);
  if (overflow.limit === undefined) return;
  if (overflow.part === "output") {
    if (!overflow.perMinute) learn(model, { outputBudget: overflow.limit });
    else {
      const account = accountOf(at.credential);
      if (account)
        learn(modelKey(at.where, at.model, account), {
          outputBudget: overflow.limit,
        });
    }
    return;
  }
  if (!overflow.perMinute) learn(model, { window: overflow.limit });
}

/** Where a run on this model starts: the window and answer budget learned for it, if any. */
export function startingFor(
  at: ModelAt,
  listedWindow: number | undefined,
): { window: number | undefined; outputBudget: number | undefined } {
  const model = modelKey(at.where, at.model);
  const account = accountOf(at.credential);
  const budgets = [
    learnedFor(model)?.outputBudget,
    account
      ? learnedFor(modelKey(at.where, at.model, account))?.outputBudget
      : undefined,
  ].filter((value): value is number => value !== undefined);
  return {
    window: windowFor(model, listedWindow),
    outputBudget: budgets.length ? Math.min(...budgets) : undefined,
  };
}

/** For tests: forget everything learned. */
export function forgetLearned(): void {
  learned.clear();
}
