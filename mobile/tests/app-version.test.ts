/**
 * Which OpenBot Mobile this is, said where a person can find it for a bug report.
 *
 * Reported in dogfooding (Mark, 11 Dec 2026): the web app and OpenBot Desktop show their version beside the
 * person's name; OpenBot Mobile showed none anywhere, Account included. ChatGPT's and Slack's phone apps say
 * theirs at the foot of their settings, so Account says it at its foot, under which OpenBot it is signed in to,
 * from the same values Report a problem shares. The screen needs a phone, so its source is read.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { versionLine } from "../src/error-details";

const source = (...parts: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...parts), "utf8");

test("the version reads as the web app's does, with the store's build beside it", () => {
  // A store build: the release the app was built from, and the store's version and build number.
  expect(
    versionLine({ release: "1.2.17", appVersion: "1.0.1", build: "42" }),
  ).toBe("OpenBot Mobile v1.2.17 · build 1.0.1 (42)");
  // A release candidate, and a release written with its v, read the same way.
  expect(
    versionLine({ release: "v1.3.0-rc.2", appVersion: "1.0.1", build: "7" }),
  ).toBe("OpenBot Mobile v1.3.0-rc.2 · build 1.0.1 (7)");
  // A development build has no store version: the release alone.
  expect(
    versionLine({ release: "1.2.17", appVersion: null, build: null }),
  ).toBe("OpenBot Mobile v1.2.17");
  // A build whose config named no release still says its build.
  expect(
    versionLine({ release: undefined, appVersion: "1.0.1", build: "42" }),
  ).toBe("OpenBot Mobile · build 1.0.1 (42)");
});

/*
 * Found fixing it: Report a problem read the store's version and build from expo-constants' `nativeAppVersion`
 * and `nativeBuildVersion`, which SDK 58's expo-constants no longer has. Both were undefined on every phone, so no
 * report carried the build, and TypeScript let it through because Constants takes any key. They are read from
 * expo-application, whose types name them; `native types` in CI typechecks that against the package.
 */
test("the store's version and build are read from expo-application, which has them", () => {
  const shared = source("src", "share-details.ts");
  expect(shared).toContain('import * as Application from "expo-application"');
  expect(shared).toContain("Application.nativeApplicationVersion");
  expect(shared).toContain("Application.nativeBuildVersion");
  expect(shared).not.toMatch(/Constants\.native/);
  // A direct dependency, so the store build links it (a package only another one pulls in is not linked).
  const manifest = JSON.parse(source("package.json")) as {
    dependencies: Record<string, string>;
  };
  expect(manifest.dependencies["expo-application"]).toBeTruthy();
});

test("Account says it at its foot, from what Report a problem shares, and it can be copied", () => {
  const account = source("app", "(tabs)", "(account)", "account.tsx");
  const shared = source("src", "share-details.ts");
  // One source for both: the line Account shows and the report read the same release and build.
  expect(shared).toMatch(
    /export const VERSION_LINE = versionLine\(installed\(\)\)/,
  );
  expect(shared).toMatch(
    /detailsText\(error, context, \{\s*\.\.\.installed\(\)/,
  );
  // Under "Signed in to", the last thing on Account, and selectable so it can be copied.
  const signedIn = account.indexOf("`Signed in to ");
  const shown = account.indexOf("{VERSION_LINE}");
  expect(signedIn).toBeGreaterThan(-1);
  expect(shown).toBeGreaterThan(signedIn);
  expect(account.slice(signedIn, shown)).toMatch(/<Text[^>]*\bselectable\b/);
  expect(account.slice(shown)).toMatch(
    /^\{VERSION_LINE\}\s*<\/Text>\s*<\/ScrollScreen>/,
  );
});
