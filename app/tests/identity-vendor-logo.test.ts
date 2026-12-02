import { expect, test } from "bun:test";
import githubLogo from "@/assets/brands/github.svg";
import { identityVendorLogo } from "@/components/plugins/plugin-logo";

/*
 * FROM DAVE'S REVIEW OF THE APPS POLISH: GitHub's and Slack's tiles took a logo from the directory
 * app's address, so the same row looked different from one organization to the next, and Slack's
 * never loaded in WebKit. GitHub's mark is bundled, like Notion's; Slack keeps its own icon.
 */
test("GitHub's account tile uses the bundled GitHub mark, the same everywhere", () => {
  expect(identityVendorLogo("github")).toBe(githubLogo);
  expect(String(identityVendorLogo("github"))).not.toMatch(/^https?:/);
});

test("Slack's account tile has no logo to load, so it keeps its own icon", () => {
  expect(identityVendorLogo("slack")).toBeUndefined();
});
