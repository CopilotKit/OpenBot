import { expect, test } from "bun:test";
import githubLogo from "@/assets/brands/github.svg";
import slackLogo from "@/assets/brands/slack.svg";
import { identityVendorLogo } from "@/components/plugins/plugin-logo";

/*
 * FROM DAVE'S REVIEW OF THE APPS POLISH: GitHub's and Slack's tiles took a logo from the directory
 * app's address, so the same row looked different from one organization to the next, and Slack's
 * never loaded in WebKit. Both marks are bundled, like Notion's.
 */
test("GitHub's account tile uses the bundled GitHub mark, the same everywhere", () => {
  expect(identityVendorLogo("github")).toBe(githubLogo);
  expect(String(identityVendorLogo("github"))).not.toMatch(/^https?:/);
});

test("Slack's account tile uses the bundled Slack mark, the same everywhere", () => {
  expect(identityVendorLogo("slack")).toBe(slackLogo);
  expect(String(identityVendorLogo("slack"))).not.toMatch(/^https?:/);
});
