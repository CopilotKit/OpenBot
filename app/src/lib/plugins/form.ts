import { z } from "zod";
import { parsesAsUrl } from "@/lib/older-browsers";

/** An HTTP header's name: the characters a header name may hold, and nothing else. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * Adding an MCP server by its address. The server decides the rest (whether it needs a key, whether
 * the address is safe to reach), so this checks only what a person can fix before pressing Add.
 */
export const addServerFormSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Give it a name.")
      .max(60, "Keep the name under 60 characters."),
    url: z
      .string()
      .trim()
      .min(1, "Enter the server's address.")
      .refine(
        (value) => parsesAsUrl(value),
        "Enter the full address, starting with https://.",
      )
      .refine(
        (value) =>
          !parsesAsUrl(value) || /^https?:$/.test(new URL(value).protocol),
        "Enter a web address that starts with https://.",
      ),
    token: z.string(),
    /**
     * The header the key goes in, for a server that reads it from a header of its own (x-api-key).
     * Empty sends it as Authorization: Bearer. Read only with a key, so a name left behind after the
     * key was cleared never holds the form up. The server refuses a header HTTP itself uses, and
     * says so.
     */
    tokenHeader: z.string(),
    /**
     * The token endpoint of the app OpenBot is part of, for a server reached as the person asking
     * through it (hostToken on replaceApp). Offered only to an admin where getDeployment says
     * hostTokenApps; empty adds the server the usual way. The server checks the rest.
     */
    hostTokenEndpoint: z.string(),
  })
  .superRefine((value, context) => {
    const endpoint = value.hostTokenEndpoint.trim();
    if (endpoint && !parsesAsUrl(endpoint))
      context.addIssue({
        code: "custom",
        path: ["hostTokenEndpoint"],
        message: "Enter the full address, starting with https://.",
      });
    const header = value.tokenHeader.trim();
    if (!value.token.trim() || !header) return;
    if (header.length > 100)
      context.addIssue({
        code: "custom",
        path: ["tokenHeader"],
        message: "Keep the header name under 100 characters.",
      });
    else if (!HEADER_NAME.test(header))
      context.addIssue({
        code: "custom",
        path: ["tokenHeader"],
        message:
          "A header name is letters, numbers and hyphens, such as x-api-key.",
      });
  });

export type AddServerFormValues = z.infer<typeof addServerFormSchema>;

/**
 * The token endpoint of the app OpenBot is part of, and the scope it is asked for, on an app's
 * Reach as the person asking screen. The server checks the rest (origin, https, the scope's words).
 */
export const hostTokenFormSchema = z.object({
  tokenEndpoint: z
    .string()
    .trim()
    .min(1, "Enter the token endpoint.")
    .refine(
      (value) => parsesAsUrl(value),
      "Enter the full address, starting with https://.",
    ),
  scope: z.string(),
});
