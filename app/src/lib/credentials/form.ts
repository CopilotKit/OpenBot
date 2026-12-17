import { z } from "zod";

/**
 * A key saved in the Vault is a model key, asked only which provider it is for: the server files it
 * under the name the Bots read. There is no connector key to choose: nothing read one, and an app's
 * key goes with the app (its own tile, or Add custom MCP).
 */
export const credentialFormSchema = z.object({
  provider: z.string().trim().min(1, "Provider is required."),
  plaintext: z.string().min(1, "Secret is required."),
});

export type CredentialFormValues = z.infer<typeof credentialFormSchema>;
