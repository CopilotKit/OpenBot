/**
 * HOW MUCH GPT WRITES: `text.verbosity` "low" on every call of a built-in Bot on GPT's profile, on a
 * model that takes it (GPT-5 and later). Owned by the GPT builder. Read by both of a built-in Bot's
 * paths: the LangGraph engine's model setup (agent-langgraph-ts/src/models/openai.ts) and the
 * server's built-in agent (its GPT profile's `wrap`). Never sent for a Bot a person connects, or for
 * any other model.
 *
 * WHY. A GPT-6.2 Sol call spends most of its time writing, about 19 seconds per 1,000 output tokens
 * (measured live, 18 Dec 2026), and OpenBot sent no `text.verbosity`, so every call wrote at the API's
 * default, `medium` (developers.openai.com/api/reference/resources/responses/methods/create, read
 * 18 Dec 2026: "Lower values will result in more concise responses ... The default is medium").
 * OpenAI's GPT-5.2 guide: "Verbosity determines how many output tokens are generated. Lowering the
 * number of tokens reduces overall latency", with the reasoning "mostly the same", and the length
 * still steerable by the prompt (developers.openai.com/api/docs/guides/latest-model/gpt-5.2, read
 * 18 Dec 2026). Codex sends `low` on every model it serves, GPT-6.2 Sol included (its served model
 * list's `default_verbosity`, 18 Dec 2026). ChatGPT's own setting is not published.
 *
 * MEASURED, NOT COPIED (18 Dec 2026, GPT-6.2 Sol at high effort, the GPT working rules, made-up
 * lookups and write-ups, 3 runs of each at `low` and at `medium`): `low` writes the same short
 * answers (the reply rules already keep them short), and saved write-ups about a fifth shorter, their
 * longest call from about 1,700 output tokens to about 1,350, with every section and fact asked for
 * still there in every run.
 *
 * ONE VALUE FOR A WHOLE CONVERSATION: OpenAI's prompt cache is keyed on it (a call that changes it
 * reads nothing from cache, `prompt_cache_diagnostics.reason` "verbosity_changed", seen live), so it
 * is a constant, never a per-step choice.
 */

export const GPT_TEXT_VERBOSITY = "low" as const;

/**
 * Whether `model` takes `text.verbosity` other than `medium`: GPT-5 and every later GPT, however its
 * id is spelt (`openai/`, `openai:`, upper case). Not an earlier GPT, gpt-oss, or any other model.
 */
export function takesTextVerbosity(model: string | undefined): boolean {
  const name =
    model
      ?.trim()
      .toLowerCase()
      .split("/")
      .at(-1)
      ?.replace(/^[a-z]+:/, "") ?? "";
  return /^gpt-(?:[5-9]|[1-9]\d)(?:[.-]|$)/.test(name);
}

/** The verbosity a built-in Bot on `profile` sends on `model`, or undefined for none. */
export function gptTextVerbosity(
  profile: string | undefined,
  model: string | undefined,
): typeof GPT_TEXT_VERBOSITY | undefined {
  return profile === "gpt" && takesTextVerbosity(model)
    ? GPT_TEXT_VERBOSITY
    : undefined;
}
