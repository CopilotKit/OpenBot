/**
 * WHAT A BOT'S OWN QUESTION OFFERS TO PICK FROM, READ FROM THE SCHEMA OF ITS ANSWER.
 *
 * A Bot connected over AG-UI pauses its run with an interrupt whose `responseSchema` is "JSON Schema
 * for the expected `resume.payload`", and the client renders it "from `message`, `responseSchema`, and
 * `metadata`" and "should validate before submitting" (docs.ag-ui.com, concepts/interrupts; read 2 Jan
 * 2027). CopilotKit's `useInterrupt` draws the interrupt's value as a picker and resumes the run with
 * the one picked (`resolve(value)`), and LangGraph's `interrupt()` returns that value to the node
 * (`Command(resume=value)`) (docs.copilotkit.ai, human-in-the-loop/useInterrupt; LangGraph,
 * "Human-in-the-loop"; read 2 Jan 2027). So a schema that lists the answers offers them as choices,
 * and the one picked is sent as the payload itself.
 *
 * FOUND ON STAGING (2 Jan 2027): a stock AG-UI Bot asked "Which venue?" with the venues in its schema,
 * and the dock offered only "Write a reply". The same question from a built-in Bot shows one answer per
 * venue. This is the one rule every surface reads: the server fills the request's `options` from it,
 * the conversation's card draws the choices and sends the payload it gives, and the server refuses a
 * payload the schema doesn't offer.
 *
 * What counts as a list of answers, one picked (the built-in Bots' questions take one answer):
 * - an `enum` of strings or numbers;
 * - a `oneOf` (or `anyOf`) of `const` strings or numbers, each labelled by its `title`;
 * - either of those as the one field of an object answer (`{ venue: "Lisbon" }`).
 * Anything else (free text, a form, yes or no) is not a list of answers: null.
 *
 * Imports nothing, so OpenBot Mobile can take a word-for-word copy (scripts/generate-mobile-shared.ts).
 */

/** One answer a Bot's question offers: what it says, and the payload the run is resumed with. */
export type InterruptChoice = { label: string; payload: unknown };

/** As many answers as a built-in question may offer (the server's `OPTIONS_MAX`). */
export const INTERRUPT_CHOICES_MAX = 50;
/** As long as one answer's words may be (the server's `OPTION_MAX`). */
const LABEL_MAX = 200;

type Picked = { label: string; value: string | number };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isAnswer = (value: unknown): value is string | number =>
  typeof value === "string" ||
  (typeof value === "number" && Number.isFinite(value));

/** The answers one schema lists directly, or null where it lists none. */
function listed(schema: unknown): Picked[] | null {
  if (!isRecord(schema)) return null;
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.every(isAnswer)) return null;
    return schema.enum.map((value) => ({ label: String(value), value }));
  }
  const each = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : null;
  if (!each) return null;
  const picks: Picked[] = [];
  for (const one of each) {
    if (!isRecord(one) || !isAnswer(one.const)) return null;
    const title = typeof one.title === "string" ? one.title.trim() : "";
    picks.push({ label: title || String(one.const), value: one.const });
  }
  return picks;
}

/** Only a list a person can read and pick from: some answers, none too many or too long or twice. */
function offered(picks: Picked[] | null): Picked[] | null {
  if (!picks || picks.length === 0 || picks.length > INTERRUPT_CHOICES_MAX)
    return null;
  const labels = picks.map((pick) => pick.label.trim());
  if (labels.some((label) => !label || Array.from(label).length > LABEL_MAX))
    return null;
  if (new Set(labels).size !== labels.length) return null;
  return picks.map((pick, index) => ({ ...pick, label: labels[index] ?? "" }));
}

/**
 * The answers a Bot's interrupt offers, in its order, with the payload each resumes the run with; null
 * where its schema isn't a list of answers to pick one from.
 */
export function interruptChoices(
  responseSchema: unknown,
): InterruptChoice[] | null {
  const direct = offered(listed(responseSchema));
  if (direct)
    return direct.map((pick) => ({ label: pick.label, payload: pick.value }));
  // An object whose one field is the pick: `{ venue: "Lisbon" }`.
  if (!isRecord(responseSchema) || !isRecord(responseSchema.properties))
    return null;
  const fields = Object.keys(responseSchema.properties);
  const field = fields[0];
  if (fields.length !== 1 || field === undefined) return null;
  const required = responseSchema.required;
  if (
    required !== undefined &&
    !(
      Array.isArray(required) &&
      (required.length === 0 ||
        (required.length === 1 && required[0] === field))
    )
  )
    return null;
  const inside = offered(listed(responseSchema.properties[field]));
  return inside
    ? inside.map((pick) => ({
        label: pick.label,
        payload: { [field]: pick.value },
      }))
    : null;
}

/**
 * Whether a payload is one of the answers the interrupt offers, or undefined where its schema offers
 * none (this rule has nothing to check it against).
 */
export function payloadOffered(
  responseSchema: unknown,
  payload: unknown,
): boolean | undefined {
  const choices = interruptChoices(responseSchema);
  if (!choices) return undefined;
  const given = JSON.stringify(payload ?? null);
  return choices.some((choice) => JSON.stringify(choice.payload) === given);
}
