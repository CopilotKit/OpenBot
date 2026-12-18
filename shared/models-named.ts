/**
 * THE MODELS A FILE NAMES, AND WHETHER THE MODEL LIST STILL OFFERS THEM: one reader for the guards in
 * OpenBot and its server that keep Bot admin's fixtures, samples and docs on models a person can pick.
 *
 * WHY. Bot admin's fixtures, API examples and tests named Claude Sonnet 4.5 (`claude-sonnet-4-5`) weeks
 * after Anthropic retired it on 30 November 2026, and models no provider lists (`gpt-6.1-pro`). The
 * retired-ID guard (scripts/retired-model-ids.test.ts) reads only quoted IDs the harness lock refuses
 * by the exact ID, so a dateless alias of a retired dated ID ("claude-sonnet-4-5" for
 * "claude-sonnet-4-5-20250929"), a picker name ("Claude Sonnet 4.5"), a YAML example and a model no
 * lock lists all went past it. A screenshot or an API example on a retired model teaches a person, and
 * a Bot that reads the docs, a model they cannot pick.
 *
 * So this reads every model a text names, as an ID in any form (`anthropic/claude-sonnet-5-5`,
 * `claude-haiku-4-5-20251001`, `gpt-6.1-terra`) or by the name the picker gives it ("Claude Sonnet
 * 5.5", "GPT-6.1 Terra", "Gemini 3.5 Flash Lite"), and says which of them a model list does not offer.
 * A guard passes it the IDs its model lock verifies.
 */

/** A model's ID in a text: a family, then at least one part with a digit (`gpt-6.1-terra`, `o3-pro`). */
const MODEL_ID =
  /(?<![\w.-])(?:(?:claude|gpt|gemini|gemma)(?:[-.][a-z0-9]+)+|o[0-9](?:-(?:pro|mini))?)(?![\w-])/g;

/**
 * A model's picker name: "Claude Sonnet 4.5", "GPT-6.1 Terra", "Gemini 3.5 Flash Lite". Not one
 * followed by a backslash, which is a pattern in a test (`/GPT-6\.1 Terra/`), not a name.
 */
const MODEL_NAME =
  /\b(?:Claude (?:Opus|Sonnet|Haiku|Fable) [0-9](?:\.[0-9])?|GPT-[0-9](?:\.[0-9])?(?: (?:Sol|Terra|Luna|Astra|Mini|Nano|Pro))?|Gemini [0-9](?:\.[0-9])? (?:Flash|Pro)(?: Lite)?)(?![\\\w.])/g;

/** The ID a picker name stands for: "Claude Sonnet 4.5" is `claude-sonnet-4-5`, "GPT-6.1 Terra" `gpt-6.1-terra`. */
export function idOfName(name: string): string {
  const id = name.toLowerCase().replace(/ /g, "-");
  return id.startsWith("claude-") ? id.replace(/\./g, "-") : id;
}

/**
 * Models a person picks somewhere else than the chat model list (an image model on its AI connection,
 * speech, embeddings), which the model lock doesn't hold.
 */
const NOT_CHAT = /-(?:image|tts|transcribe|embedding|audio|live)\b/;

/** Every chat model a text names, by ID (the picker's names turned to theirs), each once, sorted. */
export function modelsNamed(text: string): string[] {
  const found = new Set<string>();
  for (const [id] of text.matchAll(MODEL_ID))
    if (/\d/.test(id) && !NOT_CHAT.test(id)) found.add(id);
  for (const [name] of text.matchAll(MODEL_NAME)) found.add(idOfName(name));
  return [...found].sort();
}

/**
 * Whether a model list offers this ID: listed as it is, or as its dated release
 * (`claude-haiku-4-5` for `claude-haiku-4-5-20251001`), or, for a bare family name ("GPT-6"), when the
 * list offers any model of it.
 */
export function offeredBy(listed: Iterable<string>): (id: string) => boolean {
  const ids = new Set(listed);
  return (id) => {
    if (ids.has(id)) return true;
    for (const one of ids) {
      if (!one.startsWith(`${id}-`)) continue;
      const rest = one.slice(id.length + 1);
      if (/^\d{8}$/.test(rest)) return true;
      // "GPT-6", "GPT-6.2" or "Claude Opus 5" as a family is offered while any of its models is.
      if (/^(?:gpt-\d(?:\.\d)?|claude-[a-z]+-\d)$/.test(id)) return true;
    }
    return false;
  };
}

/** The models a text names that the list doesn't offer. */
export function namedNotOffered(
  text: string,
  offered: (id: string) => boolean,
): string[] {
  return modelsNamed(text).filter((id) => !offered(id));
}
