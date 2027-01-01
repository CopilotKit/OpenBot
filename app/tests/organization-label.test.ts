import { describe, expect, test } from "bun:test";
import { organizationLabel } from "@/components/organizations/organization-menu";
import { organizationInWords } from "@/lib/organizations/label";

/**
 * What OpenBot calls an organization wherever it lists one, against the names organizations really
 * carry.
 *
 * Seen on OpenBot Cloud: a person's own organization was named after their company by the sign-up,
 * from their address's domain ("CopilotKit"). OpenBot called it "Personal", the CopilotKit
 * dashboard called it "CopilotKit" beside the company's own, and one organization read as two. A
 * name the person's own organization was given that is not a person's name now shows beside
 * "Personal". The names OpenBot and the sign-up give it are still plain "Personal".
 */
describe("organizationLabel", () => {
  const own = (name: string) => organizationLabel({ personal: true, name });

  test("names given after the person read Personal", () => {
    for (const name of [
      // OpenBot Cloud's, with a typographic apostrophe (server organizations/own.ts).
      "Ada’s organization",
      // Every other OpenBot's, the whole name with a straight one.
      "Ada Lovelace's organization",
      // Nobody's name known yet.
      "My organization",
      // The sign-up's, from the person's address.
      "luciana.m's organization",
      "",
    ])
      expect(own(name)).toBe("Personal");
  });

  test("a name the person's own organization carries beyond those reads beside Personal", () => {
    expect(own("CopilotKit")).toBe("Personal · CopilotKit");
    expect(own("  Acme Research ")).toBe("Personal · Acme Research");
    // A company called something's organization is still told by "Personal" alone: the given form.
    expect(own("Northwind's organization")).toBe("Personal");
  });

  test("in a sentence, the person's own organization is 'your Personal organization' or the name they gave it, never the label", () => {
    const inWords = (name: string) =>
      organizationInWords({ personal: true, name });
    for (const name of [
      "Ada’s organization",
      "Ada Lovelace's organization",
      "My organization",
      "luciana.m's organization",
      "",
    ])
      expect(inWords(name)).toBe("your Personal organization");
    expect(inWords("CopilotKit")).toBe("CopilotKit");
    expect(inWords("  Acme Research ")).toBe("Acme Research");
    expect(organizationInWords({ personal: false, name: "Acme" })).toBe("Acme");
    expect(
      organizationInWords({ personal: false, name: "Ada’s organization" }),
    ).toBe("Ada’s organization");
  });

  test("an organization of others reads its own name", () => {
    expect(organizationLabel({ personal: false, name: "CopilotKit" })).toBe(
      "CopilotKit",
    );
    expect(
      organizationLabel({ personal: false, name: "Ada’s organization" }),
    ).toBe("Ada’s organization");
  });
});
