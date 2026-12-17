import { expect, test } from "bun:test";
import { credentialFormSchema } from "@/lib/credentials/form";

test("requires a provider and a secret", () => {
  expect(
    credentialFormSchema.safeParse({ provider: "", plaintext: "" }).success,
  ).toBeFalse();
  expect(
    credentialFormSchema.safeParse({ provider: "openai", plaintext: "sk-1" })
      .success,
  ).toBeTrue();
});
