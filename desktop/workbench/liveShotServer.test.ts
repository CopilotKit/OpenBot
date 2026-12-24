import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseLiveShot, saveLiveShot, stamp } from "./liveShotServer";
import { shotName } from "./shotName";

// The eight bytes every PNG starts with, and a few more.
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]).toString("base64");

test("a screenshot needs a view, and a PNG", () => {
  expect(parseLiveShot("{")).toBe("The screenshot is not valid JSON.");
  expect(parseLiveShot(JSON.stringify({ scene: "../x", png: PNG }))).toBe(
    "The screenshot names no view.",
  );
  expect(
    parseLiveShot(JSON.stringify({ scene: "setup", png: btoa("<svg></svg>") })),
  ).toBe("The screenshot's image is not a PNG.");
  expect(
    parseLiveShot(
      JSON.stringify({ scene: "setup", fake: "#start", png: PNG, report: {} }),
    ),
  ).toEqual({ scene: "setup", fake: "#start", png: PNG, report: {} });
});

test("a screenshot is saved by view, fake state and time, and is the latest", () => {
  const dir = mkdtempSync(join(tmpdir(), "workbench-shots-"));
  try {
    const at = new Date("2026-11-30T09:41:07.250Z");
    const saved = saveLiveShot(
      dir,
      {
        scene: "setup-update",
        fake: "#local-app-too-old",
        png: PNG,
        report: { route: "" },
      },
      at,
    );
    const base = join(
      dir,
      "live-setup-update.local-app-too-old-2026-11-30T09-41-07",
    );
    expect(saved).toEqual({ png: `${base}.png`, json: `${base}.json` });
    expect(readFileSync(saved.png).toString("base64")).toBe(PNG);
    expect(JSON.parse(readFileSync(saved.json, "utf8"))).toEqual({
      capturedAt: "2026-11-30T09:41:07.250Z",
      route: "",
    });
    expect(readFileSync(join(dir, "latest.png")).toString("base64")).toBe(PNG);
    expect(readFileSync(join(dir, "latest.json"), "utf8")).toBe(
      readFileSync(saved.json, "utf8"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file name keeps the view and the fake state's words", () => {
  expect(shotName({ scene: "setup" })).toBe("setup");
  expect(shotName({ scene: "setup-status", fake: "?stopped#status" })).toBe(
    "setup-status.stopped-status",
  );
  expect(stamp(new Date("2026-01-02T03:04:05Z"))).toBe("2026-01-02T03-04-05");
});
