import { describe, expect, test } from "bun:test";
import { agentFormSchema } from "@/lib/agents/form";
import { agentKeys } from "@/lib/agents/queries";
import { channelKeys } from "@/lib/channels/queries";

describe("coworker query keys", () => {
  test("separates the visible roster from the hidden one", () => {
    expect(agentKeys.list()).toEqual(["agents", "list", { hidden: false }]);
    expect(agentKeys.list(true)).toEqual(["agents", "list", { hidden: true }]);
    // Both lists and every profile sit under one prefix, so a mutation can invalidate all of them.
    expect(agentKeys.detail("agent_1")[0]).toBe(agentKeys.all[0]);
    expect(channelKeys.detail("channel_1")).toEqual([
      "channels",
      "detail",
      "channel_1",
    ]);
  });
});

describe("coworker form validation", () => {
  test("blank titles are valid but non-text and overlong titles are refused", () => {
    const title = agentFormSchema.shape.title;
    expect(title.parse("")).toBe("");
    expect(title.parse("   ")).toBe("");
    expect(title.parse(" Existing title ")).toBe("Existing title");
    for (const value of [undefined, null, 5, {}, "x".repeat(121)]) {
      expect(title.safeParse(value).success).toBe(false);
    }
  });
  /*
   * The server counts one character per code point (api/code-points.ts on the server), so an emoji is one. The
   * form counted JavaScript's UTF-16 units, two for an emoji, and refused a name the server takes.
   */
  test("each field takes its limit in characters as the server counts them, and refuses one more", () => {
    const { name, title, roleDescription, instructions } =
      agentFormSchema.shape;
    const fields = [
      [name, 80],
      [title, 120],
      [roleDescription, 5000],
      [instructions.unwrap(), 5000],
    ] as const;
    for (const [field, most] of fields) {
      expect(field.safeParse("a".repeat(most)).success).toBe(true);
      expect(field.safeParse("🤖".repeat(most)).success).toBe(true);
      expect(field.safeParse("a".repeat(most + 1)).success).toBe(false);
      expect(field.safeParse("🤖".repeat(most + 1)).success).toBe(false);
    }
  });

  test("accepts the fields a person fills in", () => {
    expect(
      agentFormSchema.parse({
        name: "  Expense Manager  ",
        title: "Finance Operations",
        roleDescription: "Review receipts and prepare reimbursement reports.",
        visibility: "private",
        endpoint: "",
        authValue: "",
      }).name,
    ).toBe("Expense Manager");
  });

  test("an endpoint is optional, and must look like a web address", () => {
    const valid = {
      name: "Expense Manager",
      title: "Finance Operations",
      roleDescription: "Review receipts.",
      visibility: "private" as const,
      authValue: "",
    };
    // Empty means the Bot in the box, which is what most people want first time.
    expect(agentFormSchema.safeParse({ ...valid, endpoint: "" }).success).toBe(
      true,
    );
    expect(
      agentFormSchema.safeParse({
        ...valid,
        endpoint: "https://agents.example.com/ag-ui",
      }).success,
    ).toBe(true);
    // Shape only. WHETHER an address is allowed is the server's decision, because it depends on the
    // deployment and a check that lives in a browser is a check an attacker skips.
    expect(
      agentFormSchema.safeParse({ ...valid, endpoint: "not a url" }).success,
    ).toBe(false);
  });

  test("rejects what the server would reject", () => {
    const valid = {
      name: "Expense Manager",
      title: "Finance Operations",
      roleDescription: "Review receipts.",
      visibility: "private" as const,
      endpoint: "",
      authValue: "",
    };

    expect(agentFormSchema.safeParse({ ...valid, name: "   " }).success).toBe(
      false,
    );
    expect(
      agentFormSchema.safeParse({ ...valid, name: "n".repeat(81) }).success,
    ).toBe(false);
    expect(
      agentFormSchema.safeParse({ ...valid, title: "t".repeat(121) }).success,
    ).toBe(false);
    expect(
      agentFormSchema.safeParse({
        ...valid,
        roleDescription: "r".repeat(5001),
      }).success,
    ).toBe(false);
    expect(
      agentFormSchema.safeParse({ ...valid, visibility: "everyone" }).success,
    ).toBe(false);
  });
});
