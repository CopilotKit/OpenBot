import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireBrowserLock,
  browserLockPath,
  guestBunOptions,
  requireSelectedPass,
  selectBrowserTest,
} from "./run";

// These fixtures start Bun subprocesses. Keep the repository minimum for process tests.
setDefaultTimeout(15_000);

test("the runner uses the repository browser lanes and rejects unsupported routes", () => {
  const title = "fixture > one result";
  expect(
    selectBrowserTest("app/tests/browser-bundle.test.ts", "webkit", title).cwd,
  ).toBe(".");
  expect(
    selectBrowserTest(
      "desktop/src/setupLayout.browser.test.ts",
      "chromium",
      title,
    ).cwd,
  ).toBe("desktop");
  expect(() =>
    selectBrowserTest(
      "extension/tests/recording-mark.browser.test.ts",
      "webkit",
      title,
    ),
  ).toThrow();
  expect(() =>
    selectBrowserTest("app/tests/renderer-crash.test.ts", "chromium", title),
  ).toThrow();
  expect(() =>
    selectBrowserTest(
      "app/tests/../tests/browser-bundle.test.ts",
      "chromium",
      title,
    ),
  ).toThrow();
});

test("the Workbench command refuses before acquiring a slot or invoking Docker", () => {
  const directory = mkdtempSync(
    join(tmpdir(), "openbot-workbench-route-test-"),
  );
  try {
    const lock = join(directory, "must-stay-absent", "shared.lock");
    for (const file of ["live.browser.test.ts", "appUi.browser.test.ts"]) {
      const result = Bun.spawnSync(
        [
          process.execPath,
          "--no-env-file",
          join(import.meta.dir, "run.ts"),
          `desktop/workbench/${file}`,
          "chromium",
          "a Workbench browser fixture",
        ],
        { env: { LOCAL_BROWSER_LOCK: lock }, timeout: 5_000 },
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(
        "Desktop Workbench requires an offline app frame that renders /connections with a visible heading or button.",
      );
      expect(existsSync(join(directory, "must-stay-absent"))).toBe(false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the runner requires a single exact pass on its first attempt", () => {
  const selection = selectBrowserTest(
    "desktop/src/setupLayout.browser.test.ts",
    "chromium",
    "fixture > one result",
  );
  const header = "src/setupLayout.browser.test.ts:\n";
  const pass = "(pass) fixture > one result";
  const summary = "\n1 pass\n0 fail\n";
  expect(() =>
    requireSelectedPass(header + pass + summary, selection),
  ).not.toThrow();
  for (const output of [
    header + pass.replace("one", "other") + summary,
    `${header}${pass} (attempt 2)${summary}`,
    `${header}(skip) fixture > one result${summary}`,
    `${header}${pass}\n${pass}${summary}`,
    `other.browser.test.ts:\n${pass}${summary}`,
  ]) {
    expect(() => requireSelectedPass(output, selection)).toThrow();
  }
});

test("browser runs share a per-user lock and preserve an occupied override", () => {
  expect(browserLockPath({})).toBe(
    `/tmp/openbot-browser-${process.getuid?.()}/run.lock`,
  );
  expect(() =>
    browserLockPath({ LOCAL_BROWSER_LOCK: "relative.lock" }),
  ).toThrow();
  const directory = mkdtempSync(join(tmpdir(), "openbot-browser-lock-test-"));
  try {
    const lock = browserLockPath({
      LOCAL_BROWSER_LOCK: join(directory, "shared.lock"),
    });
    const release = acquireBrowserLock(lock);
    expect(() => acquireBrowserLock(lock)).toThrow("Browser slot is busy");
    expect(existsSync(lock)).toBe(true);
    release();
    expect(existsSync(lock)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("guest Bun options suppress dotenv in nested runtime launches", () => {
  const directory = mkdtempSync(join(tmpdir(), "openbot-browser-env-test-"));
  try {
    writeFileSync(
      join(directory, ".env"),
      "OPENBOT_DOTENV_SENTINEL=synthetic\n",
    );
    const entry = join(directory, "probe.ts");
    writeFileSync(
      entry,
      'console.log(process.env.OPENBOT_DOTENV_SENTINEL ?? "absent");',
    );
    const spawn = (args: string[], env: Record<string, string>) =>
      Bun.spawnSync([process.execPath, ...args, entry], { cwd: directory, env })
        .stdout.toString()
        .trim();
    expect(spawn([], {})).toBe("synthetic");
    expect(spawn([guestBunOptions], {})).toBe("absent");
    expect(spawn([], { BUN_OPTIONS: guestBunOptions })).toBe("absent");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
