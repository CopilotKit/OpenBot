import { expect, test } from "bun:test";
import {
  GithubMark,
  identityVendorLogo,
} from "@/components/plugins/plugin-logo";

/*
 * FROM DAVE'S REVIEW OF THE APPS POLISH: GitHub's and Slack's tiles took a logo from the directory
 * app's address, so the same row looked different from one organization to the next, and Slack's
 * never loaded in WebKit. GitHub's mark is bundled; Slack keeps its own icon.
 */
test("GitHub's account tile uses the bundled GitHub mark, the same everywhere, loading nothing", () => {
  expect(identityVendorLogo("github")).toBe(GithubMark);
  expect(typeof identityVendorLogo("github")).toBe("function");
});

test("Slack's account tile has no logo to load, so it keeps its own icon", () => {
  expect(identityVendorLogo("slack")).toBeUndefined();
});
