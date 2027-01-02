import { shownEffort, thinks } from "./effort";
import type { ModelOption } from "./queries";

/**
 * Simplified's sizes: the model picker as a slider, Extra small to Extra large, in place of the full
 * list of a provider's models and their thinking efforts (All models).
 *
 * A size is a model and an effort. Each provider's models are sorted into lines by how big they are
 * (`modelRank`), the newest model of each line stands for it (the catalogue lists newest first), and
 * the sizes are spread over the lines there are, with the effort rising with the size: Extra small is
 * the smallest line at the least thinking it takes. No two sizes run the same: a size that would
 * repeat the one before thinks one step harder, or, where that would repeat the next, isn't offered,
 * so a provider can have fewer than five. With the lines of 2026-12:
 *
 * | Provider | Extra small | Small | Medium | Large | Extra large |
 * | --- | --- | --- | --- | --- | --- |
 * | OpenAI | GPT-6 Luna, low | GPT-6 Luna, medium | GPT-6.1 Terra, medium | GPT-6.2 Sol, high | GPT-6.2 Astra, extra high |
 * | Anthropic | Haiku 5.5, low | Haiku 5.5, medium | Sonnet 5.6, medium | Opus 5.6, high | Fable 5.2, extra high |
 * | Google (Gemini 4) | Hydrogen, low | Hydrogen, medium | Carbon, medium | Argon, high | Argon, extra high |
 * | Google (Gemini 3) | Flash-Lite, low | Flash-Lite, medium | Flash, medium | Pro, high | Pro, extra high |
 * | xAI | Grok 4.3, none | Grok 4.3, low | Grok 4.7, medium | Grok 4.7, high | Grok 4.7, extra high |
 *
 * Models are named in one place only, `KNOWN_TIERS`, for a maker whose ids say nothing of size. A new
 * version of a line (Opus 6, GPT-6.3 Sol) takes its line's place by being newest. A model whose id
 * says nothing about its size, and that the table doesn't know, is never a size, and stays in All
 * models. A provider where nothing says its size (a server of your own) gets one model, its default,
 * at its efforts; one whose default takes no effort has a single size (`oneSize`).
 */

export const MODEL_SIZES = [
  "xsmall",
  "small",
  "medium",
  "large",
  "xlarge",
] as const;
export type ModelSize = (typeof MODEL_SIZES)[number];

export const SIZE_LABELS: Record<ModelSize, string> = {
  xsmall: "Extra small",
  small: "Small",
  medium: "Medium",
  large: "Large",
  xlarge: "Extra large",
};

/**
 * The effort each size asks its model for, where the model takes one. Extra small asks for none, and
 * so gets the least the model takes.
 */
const SIZE_EFFORT: Record<ModelSize, string> = {
  xsmall: "none",
  small: "low",
  medium: "medium",
  large: "high",
  xlarge: "xhigh",
};

/** Efforts from least to most, to find the nearest one a model takes. */
const EFFORT_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/**
 * Words in a model's id that say how big it is: 1 is a small model, 4 the largest a maker has. Where
 * an id has several (`flash-lite`), the smallest wins.
 */
const SIZE_WORDS: Record<string, number> = {
  // Anthropic's Claude lines.
  haiku: 1,
  sonnet: 2,
  opus: 3,
  fable: 4,
  // OpenAI's GPT-6 lines, named for ever larger bodies: moon, earth, sun, stars.
  luna: 1,
  terra: 2,
  sol: 3,
  astra: 4,
  // Google's Gemini 4 lines, named for ever heavier elements.
  hydrogen: 1,
  carbon: 2,
  argon: 3,
  // Google's lines before Gemini 4.
  flash: 2,
  pro: 3,
  ultra: 4,
  // What any maker calls a size.
  nano: 0,
  tiny: 0,
  mini: 1,
  small: 1,
  lite: 1,
  fast: 1,
  instant: 1,
  medium: 2,
  large: 3,
  heavy: 4,
};

/**
 * Models whose ids say nothing of their size, ranked from their maker's price list, as `SIZE_WORDS`
 * ranks a word. A key is a model id, or the start of one up to a `-` (`grok-4.20` is also
 * `grok-4.20-0309-reasoning`). Backfill it when a maker like this ships a model: until then, the new
 * model has no size and stays in All models.
 *
 * xAI, from docs.x.ai/developers/pricing on 2026-12-02 (per million tokens, input / output): Grok 4.3
 * and Grok 4.20 at $1.25 / $2.50, Grok 4.5, 4.6 and 4.7 at $2 / $6. So 4.3 is xAI's smaller tier,
 * and 4.5 and 4.6 are older releases of 4.7's tier, never a smaller size.
 */
const KNOWN_TIERS: Record<string, number> = {
  "grok-4.3": 1,
  "grok-4.20": 1,
  "grok-4.5": 3,
  "grok-4.6": 3,
  "grok-4.7": 3,
};

/** A model's rank from `KNOWN_TIERS`, by its id or the start of it. */
function knownTier(id: string): number | undefined {
  const lower = id.toLowerCase();
  for (const [key, rank] of Object.entries(KNOWN_TIERS)) {
    if (lower === key || lower.startsWith(`${key}-`)) return rank;
  }
  return undefined;
}

/** An open model's parameter count (`llama-3.1-70b`), as a size. */
function rankOfParameters(token: string): number | undefined {
  const billions = /^(\d+(?:\.\d+)?)b$/.exec(token);
  if (!billions) return undefined;
  const count = Number(billions[1]);
  return count < 15 ? 1 : count < 80 ? 2 : count < 300 ? 3 : 4;
}

const tokens = (id: string) => id.toLowerCase().split(/[-_/:\s]+/);

/**
 * How big a model is, from its id alone: `KNOWN_TIERS`, else a size word or a parameter count.
 * Undefined when the id says nothing, unless the model is the plain one of a line its siblings name
 * (`gpt-5.5` beside `gpt-5.5-mini` and `gpt-5.5-pro`), which sits between them.
 *
 * Only a model whose maker is known (`vendor`) has a size: its maker's way of naming its lines is what
 * the words are read by. A model no maker names (a server of your own, a gateway's own alias) is named
 * by whoever runs it, and a word in that name (`team-small`, `fast`) is their name, not a size, so it
 * is never read as one.
 */
export function modelRank(
  model: ModelOption,
  siblings: readonly ModelOption[] = [],
): number | undefined {
  if (!model.vendor) return undefined;
  const known = knownTier(model.id);
  if (known !== undefined) return known;
  const ranks = tokens(model.id).flatMap((token) => {
    const rank = SIZE_WORDS[token] ?? rankOfParameters(token);
    return rank === undefined ? [] : [rank];
  });
  if (ranks.length > 0) return Math.min(...ranks);
  const named = siblings.some(
    (other) =>
      other.id.startsWith(`${model.id}-`) && modelRank(other) !== undefined,
  );
  return named ? 2.5 : undefined;
}

/** The effort a size asks of a model: its own word, else the nearest it takes, the lesser on a tie. */
export function effortForSize(
  model: ModelOption,
  size: ModelSize,
): string | null {
  if (!thinks(model)) return null;
  const efforts = model.efforts ?? [];
  const wanted = SIZE_EFFORT[size];
  if (efforts.includes(wanted)) return wanted;
  const at = (effort: string) => EFFORT_ORDER.indexOf(effort);
  const known = efforts.filter((effort) => at(effort) >= 0);
  if (known.length === 0) return efforts[0] ?? null;
  return known.reduce((best, effort) => {
    const gap = Math.abs(at(effort) - at(wanted));
    const bestGap = Math.abs(at(best) - at(wanted));
    return gap < bestGap || (gap === bestGap && at(effort) < at(best))
      ? effort
      : best;
  });
}

/** Where an effort falls, least first; -1 for none or one the list doesn't know. */
const effortAt = (effort: string | null | undefined) =>
  effort ? EFFORT_ORDER.indexOf(effort) : -1;

/** One stop on the slider: a size, and the model and effort it runs. */
export type SizeStep = {
  size: ModelSize;
  model: ModelOption;
  effort: string | null;
};

export type SizeLadder = {
  /** Extra small to Extra large, smallest first: five, or fewer where sizes would repeat. */
  steps: SizeStep[];
  /** One step: there is one size here, and the slider has nothing to choose. */
  oneSize: boolean;
};

/**
 * The newest model of each line, smallest line first. One maker's where the default's maker has
 * lines of its own, so a gateway serving several makers doesn't mix them along one slider.
 */
function lines(
  models: readonly ModelOption[],
  defaultModel: ModelOption | undefined,
): { rank: number; model: ModelOption }[] {
  const vendor = defaultModel?.vendor;
  const ranked = (pool: readonly ModelOption[]) => {
    const newest = new Map<number, ModelOption>();
    for (const model of pool) {
      const rank = modelRank(model, pool);
      // Newest first in the catalogue: the first of a line is its newest.
      if (rank !== undefined && !newest.has(rank)) newest.set(rank, model);
    }
    return [...newest]
      .sort(([a], [b]) => a - b)
      .map(([rank, model]) => ({ rank, model }));
  };
  const own = vendor
    ? ranked(models.filter((model) => model.vendor === vendor))
    : [];
  return own.length > 0 ? own : ranked(models);
}

/**
 * Which line each size takes, for fewer lines than sizes: Extra small and Small share the smallest,
 * and the largest takes what is left over, the sizes on one line told apart by their effort.
 */
const FEWER_LINES: Record<number, number[]> = {
  4: [0, 0, 1, 2, 3],
  3: [0, 0, 1, 2, 2],
  2: [0, 0, 1, 1, 1],
};

/** Which line each size takes, for as many lines as there are. */
function lineFor(size: ModelSize, count: number): number {
  const at = MODEL_SIZES.indexOf(size);
  if (count >= MODEL_SIZES.length)
    return Math.round((at * (count - 1)) / (MODEL_SIZES.length - 1));
  return FEWER_LINES[count]?.[at] ?? 0;
}

/** Two steps run the same: one model, at one effort. */
function sameRun(a: SizeStep, b: SizeStep): boolean {
  return (
    a.model.id === b.model.id &&
    (shownEffort(a.model, a.effort) ?? null) ===
      (shownEffort(b.model, b.effort) ?? null)
  );
}

/** `step`, thinking one step harder than `below` on the same model. Undefined where it can't. */
function oneUp(step: SizeStep, below: SizeStep): SizeStep | undefined {
  const floor = effortAt(shownEffort(below.model, below.effort));
  const next = (step.model.efforts ?? [])
    .filter((effort) => effortAt(effort) > floor)
    .sort((a, b) => effortAt(a) - effortAt(b))[0];
  return next ? { ...step, effort: next } : undefined;
}

/**
 * The slider for one provider's models. Undefined where there is nothing to run: no models, or no
 * line and no default to fall back on.
 */
export function sizeLadder(
  models: readonly ModelOption[],
  defaultId: string | undefined,
): SizeLadder | undefined {
  if (models.length === 0) return undefined;
  const fallback = models.find((model) => model.id === defaultId) ?? models[0];
  const found = lines(models, fallback);
  const pool = found.length > 0 ? found.map(({ model }) => model) : [fallback];
  const wanted = MODEL_SIZES.map((size): SizeStep => {
    const model = pool[lineFor(size, pool.length)] ?? fallback;
    return { size, model, effort: effortForSize(model, size) };
  });
  // No two sizes run the same. One that repeats the size before it thinks one step harder, unless
  // that repeats the size after it: then it isn't offered.
  const steps: SizeStep[] = [];
  wanted.forEach((step, at) => {
    const before = steps.at(-1);
    if (!before || !sameRun(step, before)) {
      steps.push(step);
      return;
    }
    const harder = oneUp(step, before);
    const after = wanted[at + 1];
    if (harder && !(after && sameRun(harder, after))) steps.push(harder);
  });
  return { steps, oneSize: steps.length === 1 };
}

/**
 * The stop a size sits at on a ladder: its own, or, where the ladder doesn't offer it, the nearest
 * offered, the smaller on a tie.
 */
export function stopFor(ladder: SizeLadder, size: ModelSize): number {
  const wanted = MODEL_SIZES.indexOf(size);
  let best = 0;
  ladder.steps.forEach((step, at) => {
    const gap = Math.abs(MODEL_SIZES.indexOf(step.size) - wanted);
    const bestGap = Math.abs(
      MODEL_SIZES.indexOf(ladder.steps[best]?.size ?? "medium") - wanted,
    );
    if (gap < bestGap) best = at;
  });
  return best;
}

/**
 * The size a pick is called by, where the picker names a size at all: on a ladder that offers more
 * than one, a pick whose model a step runs is that step's size (the one nearest its effort, as
 * `sizeOf` reads it). Undefined for any other pick (a model no size runs, picked in All models or
 * given to a job by a Bot, or the one model of a server of your own): that pick is called by its
 * model's own name, never by the size of some other model it sits nearest, so the model the picker
 * names is the model that runs.
 */
export function sizeNamed(
  ladder: SizeLadder,
  pick: { model: string; effort: string | null },
  models: readonly ModelOption[],
): ModelSize | undefined {
  if (ladder.oneSize) return undefined;
  if (!ladder.steps.some((step) => step.model.id === pick.model))
    return undefined;
  return sizeOf(ladder, pick, models);
}

/**
 * Where a pick sits on the slider. Exactly a step's model and effort, that step. Otherwise (a pick made in
 * All models) the step on the same model with the nearest effort, then, of the steps whose model is
 * nearest in size, the one nearest in effort. Undefined for a model whose id says nothing of its size and runs on no step.
 */
export function sizeOf(
  ladder: SizeLadder,
  pick: { model: string; effort: string | null },
  models: readonly ModelOption[],
): ModelSize | undefined {
  const option = models.find((model) => model.id === pick.model);
  const running = shownEffort(option, pick.effort) ?? null;
  const exact = ladder.steps.find(
    (step) =>
      step.model.id === pick.model &&
      (shownEffort(step.model, step.effort) ?? null) === running,
  );
  if (exact) return exact.size;
  /** Of `steps`, the one whose effort is nearest the pick's, the smaller on a tie. */
  const nearestEffort = (steps: SizeStep[]) =>
    steps.reduce((best, step) =>
      Math.abs(effortAt(step.effort) - effortAt(running)) <
      Math.abs(effortAt(best.effort) - effortAt(running))
        ? step
        : best,
    ).size;
  const sameModel = ladder.steps.filter((step) => step.model.id === pick.model);
  if (sameModel.length > 0) return nearestEffort(sameModel);
  if (!option) return undefined;
  const rank = modelRank(option, models);
  if (rank === undefined) return undefined;
  // The steps whose model is nearest in size, and of those the one nearest in effort: Grok 4.6 at
  // High reads as Grok 4.7 at High, Large.
  const gap = (step: SizeStep) =>
    Math.abs((modelRank(step.model, models) ?? 0) - rank);
  const nearest = Math.min(...ladder.steps.map(gap));
  return nearestEffort(ladder.steps.filter((step) => gap(step) === nearest));
}
