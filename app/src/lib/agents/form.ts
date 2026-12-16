import { z } from "zod";
import type { UpdateBotRequest } from "@/lib/api/generated/model";

/**
 * Browser-side coworker form contract. Limits match the server parser so validation errors can be
 * shown next to fields before submit.
 */
export const agentFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(80, "Name must be 80 characters or fewer."),
  title: z.string().trim().max(120, "Title must be 120 characters or fewer."),
  roleDescription: z
    .string()
    .trim()
    .min(1, "A description of what it does is required.")
    .max(5000, "What it does must be 5000 characters or fewer."),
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
   * The starter Bot's instructions, which only its Setup page sends. Absent leaves them as they are.
   */
  instructions: z
    .string()
    .trim()
    .min(1, "Instructions are required.")
    .max(5000, "Instructions must be 5000 characters or fewer.")
    .optional(),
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
    ...(patch.instructions === undefined
      ? {}
      : { instructions: patch.instructions }),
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
