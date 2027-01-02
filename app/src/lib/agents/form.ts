import {
  BOT_TEXT_MOST,
  BOT_TEXT_WORDS,
  type BotTextField,
  characterCount,
} from "@openbot/shared/bot-text";
import { z } from "zod";
import type { UpdateBotRequest } from "@/lib/api/generated/model";

/**
 * One of a Bot's texts, trimmed and held to the server's limit as the server counts it (shared/bot-text.ts, which
 * the phone reads too), so neither app refuses what the other saved.
 */
const botText = (field: BotTextField) => {
  const trimmed = z.string().trim();
  const filled =
    field === "title" ? trimmed : trimmed.min(1, BOT_TEXT_WORDS[field].empty);
  return filled.refine(
    (text) => characterCount(text) <= BOT_TEXT_MOST[field],
    BOT_TEXT_WORDS[field].tooLong,
  );
};

/**
 * Browser-side coworker form contract. Limits match the server parser so validation errors can be
 * shown next to fields before submit.
 */
export const agentFormSchema = z.object({
  name: botText("name"),
  title: botText("title"),
  roleDescription: botText("roleDescription"),
  visibility: z.enum(["public", "private"]),
  /**
   * The AG-UI endpoint this coworker runs on. Empty means the Bot in the box.
   *
   * Only URL shape is checked here; deployment allow/deny rules are server-side.
   */
  endpoint: z
    .string()
    .trim()
    .refine(
      (value) => value === "" || /^https?:\/\/\S+$/.test(value),
      "Enter a web address starting with http:// or https://.",
    ),
  /**
   * A key the agent sits behind. WRITE-ONLY: it is never sent back from the server, so this field is
   * always empty when editing, and leaving it empty keeps whatever key is already set.
   */
  authValue: z.string(),
  /**
   * A computer of its own. Optional because only the New Bot sheet and the Setup row ask it: every
   * other form leaves it out, and the server reads absent as "leave it as it is".
   */
  isolated: z.boolean().optional(),
  /**
   * What the Bot is told, kept apart from What it does: its Setup's Instructions field. A change sends
   * it as `ownInstructions` (`botChange`), for the starter Bot and every other Bot alike. Absent leaves
   * them as they are.
   */
  instructions: botText("instructions").optional(),
});

export type AgentFormValues = z.infer<typeof agentFormSchema>;

export const emptyAgentForm: AgentFormValues = {
  name: "",
  title: "",
  roleDescription: "",
  visibility: "private",
  endpoint: "",
  authValue: "",
};

/** Convert form values to API input; omit an empty key so editing preserves the current credential. */
export function agentInputFrom(values: AgentFormValues) {
  return {
    name: values.name,
    title: values.title,
    roleDescription: values.roleDescription,
    visibility: values.visibility,
    endpoint: values.endpoint,
    ...(values.authValue.trim()
      ? { auth: { header: "Authorization", value: values.authValue.trim() } }
      : {}),
    ...(values.isolated === undefined ? {} : { isolated: values.isolated }),
    ...(values.instructions === undefined
      ? {}
      : { instructions: values.instructions }),
  };
}

/**
 * A change to a Bot: exactly the fields in `patch`, which holds only what the person changed, and
 * nothing filled in from the Bot as the screen read it. A field left out keeps its value on the
 * server (`changeBody` in mutations.ts), so a save from a page opened before somebody else changed
 * the Bot never writes their change back to what this page read.
 *
 * The endpoint goes only when it is a new one: the route checks any endpoint it is sent as one
 * somebody typed, against the deployment's rules as they are today, and empty leaves the stored one
 * where it is. A key goes only when one was typed, since an empty one keeps the current key.
 */
export function botChange(patch: Partial<AgentFormValues>): UpdateBotRequest {
  return {
    ...(patch.name === undefined ? {} : { name: patch.name }),
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.roleDescription === undefined
      ? {}
      : { roleDescription: patch.roleDescription }),
    ...(patch.visibility === undefined ? {} : { visibility: patch.visibility }),
    ...(patch.endpoint ? { endpoint: patch.endpoint } : {}),
    ...(patch.authValue?.trim()
      ? { auth: { header: "Authorization", value: patch.authValue.trim() } }
      : {}),
    ...(patch.isolated === undefined ? {} : { isolated: patch.isolated }),
    // What it is told, apart from What it does: a change to one never touches the other.
    ...(patch.instructions === undefined
      ? {}
      : { ownInstructions: patch.instructions }),
  } as UpdateBotRequest;
}

/**
 * The Setup dialog's Agent URL: the form's own check, and not empty, because an empty endpoint on a
 * change leaves the stored one as it is, so saving one would look done and change nothing.
 */
export const agentEndpointSchema = agentFormSchema.shape.endpoint.refine(
  (value) => value !== "",
  "Enter a web address starting with http:// or https://.",
);

/** The longest agent address a link may hand New Bot: the length browsers and servers all take. */
const LINKED_ADDRESS_MAX = 2048;

/**
 * An agent's address handed to New Bot by a link (`/bots?agentAddress=…`), as it is kept, or
 * undefined when the link's value is not one to fill in.
 *
 * A Bot's how-to answer links New Bot with the address the person gave it, so the person lands on the
 * form with it filled in and connects the agent themselves: connecting an outside agent stays theirs
 * to do, as adding a custom connector is in Claude and ChatGPT (from Settings, never from a chat).
 * The link fills in, and never submits: Claude Code's deep links fill the prompt and never run it
 * (code.claude.com/docs/en/deep-links), and Cursor's install links ask before installing
 * (cursor.com/docs/mcp/install-links).
 *
 * Kept only when it is an address the Agent address field takes, with nothing in it that is a
 * secret: http or https, no name or password before the host, and at most 2048 characters. Anything
 * else (a `javascript:` address, a word, a number the router read from the address) is dropped.
 */
export function linkedAgentAddress(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const address = value.trim();
  if (address === "" || address.length > LINKED_ADDRESS_MAX) return undefined;
  if (!agentEndpointSchema.safeParse(address).success) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    return undefined;
  if (parsed.username !== "" || parsed.password !== "") return undefined;
  return address;
}

/**
 * The Bots page's address (`/bots`): `new` opens New Bot, and `agentAddress` opens it to connect the
 * agent at that address, filled in (`linkedAgentAddress`). That is what a Bot's how-to answer links
 * to when the person asks it to connect an outside agent; the person still names the Bot, picks the
 * framework and presses Create Bot. An address the form wouldn't take is dropped, and the page opens
 * as it would without it. An older app drops the parameter too, since the schema keeps only the keys
 * it knows, so the same link opens Bots there.
 *
 * The server's screen guide builds that link and reads this file for `agentAddress`, so renaming the
 * parameter fails the server's guide test before a Bot hands out a link that fills in nothing.
 */
export const botsPageSearch = z.object({
  new: z.boolean().optional(),
  agentAddress: z
    .unknown()
    .transform(linkedAgentAddress)
    .optional()
    .catch(undefined),
});
