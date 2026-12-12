import { expect, setDefaultTimeout, test } from "bun:test";
import {
  check,
  isPrerelease,
  pinsOfDesktopCli,
  pinsOfManifest,
} from "./check-stable-pins";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * The rule against pins OpenBot actually carried: the CopilotKit runtime canary the back end ran on
 * after 1.91.0 shipped, and the preview build of the Intelligence CLI OpenBot Desktop bundles.
 */

const TODAY = "2026-12-10";

test("canaries, release candidates and preview builds are pre-releases; releases and ranges of them are not", () => {
  for (const version of [
    "1.88.1-canary.openbot-thread-after",
    "0.17.0-rc.4",
    "next",
    "^1.2.0-beta.1",
    "https://pkg.pr.new/CopilotKit/Intelligence/copilotkit@c18d337",
    "github:CopilotKit/CopilotKit#main",
  ])
    expect([version, isPrerelease(version)]).toEqual([version, true]);
  for (const version of [
    "1.92.0",
    "^4.4.3",
    "^19.2.0",
    "~0.5.0",
    "^18 || ^19 || ^19.0.0",
    "workspace:*",
    "5.0.1",
  ])
    expect([version, isPrerelease(version)]).toEqual([version, false]);
});

const APP = JSON.stringify({
  dependencies: {
    "@copilotkit/react-core": "1.88.1-canary.openbot-thread-after",
    "@ag-ui/core": "1.0.5",
    "@openbot/shared": "workspace:*",
  },
});
const CLI = JSON.stringify({
  cli: "https://pkg.pr.new/CopilotKit/Intelligence/copilotkit@c18d337",
});
const pins = [
  ...pinsOfManifest("app/package.json", APP),
  ...pinsOfDesktopCli("desktop/intelligence-cli.json", CLI),
];

test("CI fails on a pre-release pin with no exception, naming it", () => {
  expect(check(pins, [], TODAY).map((finding) => finding.line)).toEqual([
    "app/package.json: @copilotkit/react-core is pinned to 1.88.1-canary.openbot-thread-after, a pre-release. Move it to a stable release, or add it to prerelease-pins.json with why and until (at most 30 days).",
    "desktop/intelligence-cli.json: copilotkit (Intelligence CLI) is pinned to https://pkg.pr.new/CopilotKit/Intelligence/copilotkit@c18d337, a pre-release. Move it to a stable release, or add it to prerelease-pins.json with why and until (at most 30 days).",
  ]);
});

test("an exception holds until its day, says why, runs at most 30 days and matches a pin", () => {
  const cli = {
    name: "copilotkit (Intelligence CLI)",
    version: "https://pkg.pr.new/CopilotKit/Intelligence/copilotkit@c18d337",
    why: "Moves with a Desktop install run.",
  };
  const canary = {
    name: "@copilotkit/react-core",
    version: "1.88.1-canary.openbot-thread-after",
    why: "Waiting for CopilotKit PR 8609.",
  };
  expect(
    check(
      pins,
      [
        { ...cli, until: "2026-12-10" },
        { ...canary, until: "2027-01-09" },
      ],
      TODAY,
    ),
  ).toEqual([]);
  const lines = check(
    pins,
    [
      { ...cli, until: "2026-12-09" },
      { ...canary, why: "", until: "2027-02-01" },
      {
        name: "ai",
        version: "7.0.0-beta.1",
        why: "Trying it.",
        until: "2026-12-20",
      },
    ],
    TODAY,
  ).map((finding) => finding.line);
  expect(lines).toEqual([
    "prerelease-pins.json: the exception for copilotkit (Intelligence CLI)@https://pkg.pr.new/CopilotKit/Intelligence/copilotkit@c18d337 ran out on 2026-12-09. Move it to a stable release, or renew it with a new reason.",
    "prerelease-pins.json: the exception for @copilotkit/react-core@1.88.1-canary.openbot-thread-after runs to 2027-02-01, more than 30 days ahead.",
    "prerelease-pins.json: the exception for @copilotkit/react-core@1.88.1-canary.openbot-thread-after says no why.",
    "prerelease-pins.json: nothing is pinned to ai@7.0.0-beta.1 any more. Remove the exception.",
  ]);
});
