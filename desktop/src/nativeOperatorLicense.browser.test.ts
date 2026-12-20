import { describe, expect } from "bun:test";
import { test } from "../../tests/support/browser-test";
import {
  asked,
  browser,
  open,
  settled,
  withSetupWindow,
} from "./setupLayout.browser.harness";

withSetupWindow();

/** What the window shows now: its headings, buttons, problems and status lines, and the field. */
async function shown(page: Awaited<ReturnType<typeof browser.newPage>>) {
  return page.evaluate(() => {
    const texts = (selector: string) =>
      [...document.querySelectorAll(selector)].map(
        (element) => element.textContent,
      );
    return {
      headings: texts("h1, h2"),
      buttons: texts("button"),
      statusLines: texts('[role="status"]'),
      licenseField: texts("#native-operator-license").length,
      statusReads: globalThis.__workbench
        ?.calls()
        .filter(({ command }) => command === "native_operator_license_status")
        .length,
    };
  });
}

type Page = Awaited<ReturnType<typeof browser.newPage>>;
/** How the fake shell ends a call: with a status, with a problem, or never. */
type Ending = { status: string } | { fails: string } | "hangs";

/**
 * A fake shell for the orders between Import license and the status read that follows
 * preparation, as the real shell can produce them. The installation was prepared in an earlier
 * session, so the status read answers "missing" at once while Install prepares again. The first
 * read after preparation ends as `read` says. Later reads, such as Retry's, answer "missing" at
 * once. Each import ends as the next entry of `imports` says. `__order` is what the shell saw, so
 * a test can prove its order happened.
 */
async function stage(
  page: Page,
  setup: {
    prepMs: number;
    read: { ms: number; ending: Ending };
    imports: { ms: number; ending: Ending }[];
  },
) {
  await page.evaluate(({ prepMs, read, imports }) => {
    const shell = globalThis as { __order?: string[] };
    const order: string[] = [];
    shell.__order = order;
    const end = (
      ending: Ending,
      ms: number,
      said: (failed: boolean) => void,
    ) =>
      ending === "hangs"
        ? new Promise(() => {})
        : new Promise((resolve, reject) =>
            setTimeout(() => {
              said("fails" in ending);
              if ("fails" in ending) reject({ said: ending.fails });
              else resolve(ending);
            }, ms),
          );
    globalThis.__workbench?.setAnswer("prepare_installation", {
      mode: "script",
      run: () =>
        new Promise((resolve) => setTimeout(() => resolve(null), prepMs)),
    });
    let reads = 0;
    globalThis.__workbench?.setAnswer("native_operator_license_status", {
      mode: "script",
      run: () => {
        const latest = globalThis.__workbench
          ?.calls()
          .filter(({ command }) => command === "prepare_installation")
          .at(-1);
        if (!latest?.settled) return { status: "missing" };
        reads += 1;
        if (reads > 1) {
          order.push("read again");
          return { status: "missing" };
        }
        order.push("read started");
        return end(read.ending, read.ms, () => order.push("read answered"));
      },
    });
    let imported = 0;
    globalThis.__workbench?.setAnswer("native_operator_license_import", {
      mode: "script",
      run: () => {
        const next = imports[imported] ?? imports[imports.length - 1];
        imported += 1;
        order.push("import started");
        return end(next.ending, next.ms, (failed) =>
          order.push(failed ? "import failed" : "import answered"),
        );
      },
    });
  }, setup);
}

/**
 * Waits until the fake shell has seen `done`: that many events, or that event. The wait has no
 * clock of its own: the test's own limit ends it. Then waits for the window to rest.
 */
async function untilOrder(page: Page, done: number | string) {
  const seen = await page.evaluate(async (wanted) => {
    const shell = globalThis as { __order?: string[] };
    const reached = () =>
      typeof wanted === "number"
        ? (shell.__order?.length ?? 0) >= wanted
        : Boolean(shell.__order?.includes(wanted));
    while (!reached()) await new Promise((rest) => setTimeout(rest, 50));
    return [...(shell.__order ?? [])];
  }, done);
  await settled(page);
  return seen;
}

/**
 * Waits until the latest status read has settled, and says how. The wait has no clock of its own:
 * the test's own limit ends it.
 */
async function untilLatestReadSettles(page: Page) {
  return page.evaluate(async () => {
    const latest = () =>
      globalThis.__workbench
        ?.calls()
        .filter(({ command }) => command === "native_operator_license_status")
        .at(-1)?.settled;
    while (!latest()) await new Promise((rest) => setTimeout(rest, 50));
    return latest();
  });
}

/**
 * Adds "read timed out" to the fake shell's order each time the window gives up waiting for a
 * status read (it warns with the timeout message), so a test can prove its 10-second wait ran out.
 */
async function noteTimeouts(page: Page) {
  await page.evaluate(() => {
    const shell = globalThis as { __order?: string[] };
    const warn = console.warn;
    console.warn = (...said: unknown[]) => {
      if (said[1] === "OpenBot did not hear back from the local installation.")
        shell.__order?.push("read timed out");
      warn(...said);
    };
  });
}

async function importLicense(page: Page) {
  const field = page.getByLabel("Operator-issued license", { exact: true });
  await field.waitFor();
  await field.fill("isolated-browser-fixture");
  await page.getByRole("button", { name: "Import license" }).click();
}

const REFUSED = "The license was refused.";
const UNREADABLE = "The license store could not be read.";

describe.skipIf(!asked)("the native Self-Contained license step", () => {
  for (const [width, height, colorScheme] of [
    [375, 667, "light"],
    [430, 932, "light"],
    [1440, 900, "light"],
    [1440, 900, "dark"],
  ] as const) {
    test(`imports a license and continues from ${width}x${height} (${colorScheme})`, async () => {
      const page = await browser.newPage({
        viewport: { width, height },
        colorScheme,
      });
      try {
        await open(page);
        await page.evaluate(() => {
          globalThis.__workbench?.setAnswer("native_operator_license_status", {
            mode: "value",
            value: { status: "missing" },
          });
          globalThis.__workbench?.setAnswer("native_operator_license_import", {
            mode: "value",
            value: {
              status: "valid",
              expiresAt: "2040-02-01T00:00:00Z",
            },
          });
        });
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page
          .getByRole("heading", { name: "Deployment license" })
          .waitFor();
        const field = page.getByLabel("Operator-issued license", {
          exact: true,
        });
        expect(
          await field.evaluate((element) => (element as HTMLInputElement).type),
        ).toBe("password");
        await settled(page);
        const screenshots = process.env.OPENBOT_APP_SHOTS;
        if (screenshots) {
          await page.screenshot({
            path: `${screenshots}/native-license-${width}x${height}-${colorScheme}.png`,
          });
        }
        await field.fill("isolated-browser-fixture");
        await page.getByRole("button", { name: "Import license" }).click();
        await page
          .getByText("Deployment license verified.", { exact: true })
          .waitFor();
        expect(
          await field.evaluate(
            (element) => (element as HTMLInputElement).value,
          ),
        ).toBe("");
        const call = await page.evaluate(
          () =>
            globalThis.__workbench
              ?.calls()
              .find(
                ({ command }) => command === "native_operator_license_import",
              )?.args,
        );
        expect(call).toEqual({ token: "isolated-browser-fixture" });
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      } finally {
        await page.close();
      }
    }, 30_000);
  }
  for (const legacy of ["ordinary", "older shell"]) {
    test(`${legacy} setup keeps the existing account flow`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        // Every heading the page ever shows, from its first paint: the license screen for a
        // single frame counts.
        await page.addInitScript(`
          globalThis.__headings = [];
          new MutationObserver(() => {
            for (const heading of document.querySelectorAll("h1, h2")) {
              const said = heading.textContent ?? "";
              if (!globalThis.__headings.includes(said))
                globalThis.__headings.push(said);
            }
          }).observe(document, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        `);
        await open(page);
        // The shell answers late, as a real IPC round trip does.
        await page.evaluate((older) => {
          globalThis.__workbench?.setAnswer(
            "native_operator_license_status",
            older
              ? {
                  mode: "script",
                  run: () =>
                    new Promise((_, reject) =>
                      setTimeout(
                        () =>
                          reject(
                            "Command native_operator_license_status not found",
                          ),
                        500,
                      ),
                    ),
                }
              : { mode: "delay", ms: 500, value: null },
          );
        }, legacy === "older shell");
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
        const headings = await page.evaluate(
          () => (globalThis as { __headings?: string[] }).__headings,
        );
        console.log(`${legacy} headings shown: ${JSON.stringify(headings)}`);
        expect(headings).toContain("Connect your AI");
        expect(headings).not.toContain("Deployment license");
        expect(
          await page
            .getByLabel("Operator-issued license", { exact: true })
            .count(),
        ).toBe(0);
        expect(
          await page.evaluate(() =>
            globalThis.__workbench
              ?.calls()
              .some(
                ({ command }) => command === "native_operator_license_import",
              ),
          ),
        ).toBe(false);
      } finally {
        await page.close();
      }
    }, 30_000);
  }

  test("while preparation runs, the window never asks for a license it has no field for", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      // Every moment from the first paint where the window asks for the license with no field to
      // type it in: a single frame counts.
      await page.addInitScript(`
        globalThis.__asksWithoutField = [];
        globalThis.__headings = [];
        new MutationObserver(() => {
          const headings = [...document.querySelectorAll("h1, h2")].map(
            (heading) => heading.textContent ?? "",
          );
          for (const said of headings)
            if (!globalThis.__headings.includes(said))
              globalThis.__headings.push(said);
          const asks =
            headings.includes("Deployment license") ||
            (document.body?.textContent ?? "").includes("Enter the license");
          if (asks && !document.querySelector("#native-operator-license"))
            globalThis.__asksWithoutField.push(headings.join(" | "));
        }).observe(document, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      `);
      await open(page);
      // Preparation runs until the test ends it; the status read says "preparing" meanwhile, as
      // the shell's does.
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("prepare_installation", {
          mode: "script",
          run: () =>
            new Promise((resolve) => {
              (globalThis as { __endPrep?: () => void }).__endPrep = () =>
                resolve(null);
            }),
        });
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () => {
            const latest = globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "prepare_installation")
              .at(-1);
            return { status: latest?.settled ? "missing" : "preparing" };
          },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      expect(await untilLatestReadSettles(page)).toBeTruthy();
      await settled(page);
      const during = await shown(page);
      console.log(`while preparation runs: ${JSON.stringify(during)}`);
      expect(during.licenseField).toBe(0);
      expect(
        await page.evaluate(
          () =>
            (globalThis as { __asksWithoutField?: string[] })
              .__asksWithoutField,
        ),
      ).toEqual([]);
      expect(during.headings).toContain(
        "Getting OpenBot ready on this computer",
      );
      await page.evaluate(() =>
        (globalThis as { __endPrep?: () => void }).__endPrep?.(),
      );
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
      await page.getByRole("heading", { name: "Deployment license" }).waitFor();
      const asked = await page.evaluate(
        () =>
          (globalThis as { __asksWithoutField?: string[] }).__asksWithoutField,
      );
      console.log(
        `asked for a license with no field: ${JSON.stringify(asked)}`,
      );
      expect(asked).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a status read that keeps failing offers Retry, and a good read clears the problem", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      // The shell's status read fails with a real problem until the test repairs it.
      await page.evaluate(() => {
        const shell = globalThis as { __statusBroken?: boolean };
        shell.__statusBroken = true;
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () =>
            shell.__statusBroken
              ? Promise.reject({ said: "The license store could not be read." })
              : { status: "missing" },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const failure = page.getByText("The license store could not be read.", {
        exact: true,
      });
      await failure.waitFor();
      await settled(page);
      console.log(
        `after a failed status read: ${JSON.stringify(await shown(page))}`,
      );
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor({ timeout: 5_000 });
      await page.evaluate(() => {
        (globalThis as { __statusBroken?: boolean }).__statusBroken = false;
      });
      await retry.click();
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
      expect(await failure.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a status problem from a failed preparation clears when Retry preparation runs", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        // The first preparation fails; the next one takes a moment and succeeds.
        let prepared = 0;
        globalThis.__workbench?.setAnswer("prepare_installation", {
          mode: "script",
          run: () => {
            prepared += 1;
            if (prepared === 1)
              return Promise.reject({ said: "Preparation broke." });
            return new Promise((resolve) =>
              setTimeout(() => resolve(null), 1_500),
            );
          },
        });
        // The status read follows the latest preparation, as the shell's does: preparing while it
        // runs, a real problem after it failed, missing once it completed.
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () => {
            const latest = globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "prepare_installation")
              .at(-1);
            if (!latest?.settled) return { status: "preparing" };
            if (latest.settled === "rejected")
              return Promise.reject({
                said: "The license store could not be read.",
              });
            return { status: "missing" };
          },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const failure = page.getByText("The license store could not be read.", {
        exact: true,
      });
      await failure.waitFor();
      await page.getByRole("button", { name: "Retry preparation" }).click();
      await settled(page);
      console.log(
        `while preparation runs again: ${JSON.stringify(await shown(page))}`,
      );
      await page
        .getByText("Preparing the local installation…", { exact: true })
        .waitFor({ timeout: 5_000 });
      expect(await failure.count()).toBe(0);
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
      expect(await failure.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a status read that never answers offers Retry, never the license screen", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await page.addInitScript(`
        globalThis.__headings = [];
        new MutationObserver(() => {
          for (const heading of document.querySelectorAll("h1, h2")) {
            const said = heading.textContent ?? "";
            if (!globalThis.__headings.includes(said))
              globalThis.__headings.push(said);
          }
        }).observe(document, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      `);
      await open(page);
      // The status read hangs until the test repairs the shell.
      await page.evaluate(() => {
        const shell = globalThis as { __statusHung?: boolean };
        shell.__statusHung = true;
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () =>
            shell.__statusHung ? new Promise(() => {}) : { status: "missing" },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      try {
        await retry.waitFor({ timeout: 20_000 });
      } finally {
        console.log(
          `while the status read hangs: ${JSON.stringify(await shown(page))}`,
        );
      }
      expect(
        await page.evaluate(
          () => (globalThis as { __headings?: string[] }).__headings,
        ),
      ).not.toContain("Deployment license");
      await page.evaluate(() => {
        (globalThis as { __statusHung?: boolean }).__statusHung = false;
      });
      await retry.click();
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a later status read that never answers still offers Retry", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        const shell = globalThis as { __statusHung?: boolean };
        shell.__statusHung = true;
        globalThis.__workbench?.setAnswer("prepare_installation", {
          mode: "script",
          run: () =>
            new Promise((resolve) => setTimeout(() => resolve(null), 1_500)),
        });
        // As the real shell does, the read answers "preparing" while preparation runs. It then
        // goes silent for the read that follows preparation, until the test repairs it.
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () => {
            const latest = globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "prepare_installation")
              .at(-1);
            if (!latest?.settled) return { status: "preparing" };
            return shell.__statusHung
              ? new Promise(() => {})
              : { status: "missing" };
          },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const silence = page.getByText(
        "OpenBot did not hear back from the local installation.",
        { exact: true },
      );
      await silence.waitFor({ timeout: 20_000 });
      await settled(page);
      console.log(
        `after the later read went silent: ${JSON.stringify(await shown(page))}`,
      );
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await retry.waitFor({ timeout: 2_000 });
      // The last answer was "preparing", so there is nothing to import yet: only Retry.
      const field = page.getByLabel("Operator-issued license", { exact: true });
      expect(await field.count()).toBe(0);
      await page.evaluate(() => {
        (globalThis as { __statusHung?: boolean }).__statusHung = false;
      });
      await retry.click();
      await silence.waitFor({ state: "hidden", timeout: 5_000 });
      await field.waitFor();
      expect(await retry.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 45_000);

  for (const late of ["answers late", "never answers"] as const) {
    test(`an import is not undone by a status read that ${late}`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        await open(page);
        await page.evaluate((hang) => {
          const shell = globalThis as { __laterRead?: boolean };
          globalThis.__workbench?.setAnswer("prepare_installation", {
            mode: "script",
            run: () =>
              new Promise((resolve) => setTimeout(() => resolve(null), 1_500)),
          });
          // An installation prepared in an earlier session: the shell answers "missing" at once,
          // even while preparation runs again. The read that follows preparation is still in
          // flight when the person imports: it answers with the old status later, or never.
          let reads = 0;
          globalThis.__workbench?.setAnswer("native_operator_license_status", {
            mode: "script",
            run: () => {
              reads += 1;
              if (reads === 1) return { status: "missing" };
              shell.__laterRead = true;
              return hang
                ? new Promise(() => {})
                : new Promise((resolve) =>
                    setTimeout(() => resolve({ status: "missing" }), 3_000),
                  );
            },
          });
          globalThis.__workbench?.setAnswer("native_operator_license_import", {
            mode: "value",
            value: { status: "valid", expiresAt: "2040-02-01T00:00:00Z" },
          });
        }, late === "never answers");
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        const field = page.getByLabel("Operator-issued license", {
          exact: true,
        });
        await field.waitFor();
        // Import once preparation has finished and the read that follows it is in flight.
        const laterReadInFlight = () =>
          page.evaluate(() => {
            const calls = globalThis.__workbench?.calls() ?? [];
            const later = calls
              .filter(
                ({ command }) => command === "native_operator_license_status",
              )
              .at(-1);
            return Boolean(
              (globalThis as { __laterRead?: boolean }).__laterRead &&
                later &&
                !later.settled &&
                calls.some(
                  ({ command, settled }) =>
                    command === "prepare_installation" && settled,
                ),
            );
          });
        let inFlight = false;
        for (let waited = 0; waited < 10_000 && !inFlight; waited += 100) {
          inFlight = await laterReadInFlight();
          if (!inFlight) await page.waitForTimeout(100);
        }
        expect(inFlight).toBe(true);
        await field.fill("isolated-browser-fixture");
        await page.getByRole("button", { name: "Import license" }).click();
        await page
          .getByText("Deployment license verified.", { exact: true })
          .waitFor();
        // Past the late answer. A read that never answers is waited past its own 10-second wait,
        // the one thing a condition cannot show.
        if (late === "never answers") await page.waitForTimeout(11_000);
        // The stale read really ended after the import: it answered, or it is still silent.
        const stale =
          late === "answers late"
            ? await untilLatestReadSettles(page)
            : await page.evaluate(
                () =>
                  globalThis.__workbench
                    ?.calls()
                    .filter(
                      ({ command }) =>
                        command === "native_operator_license_status",
                    )
                    .at(-1)?.settled ?? "pending",
              );
        await settled(page);
        expect(stale).toBe(late === "answers late" ? "resolved" : "pending");
        const after = await shown(page);
        console.log(`after the stale read (${late}): ${JSON.stringify(after)}`);
        expect(after.statusLines).toContain("Deployment license verified.");
        expect(after.buttons).toContain("Continue");
        expect(after.buttons).not.toContain("Retry");
        expect(
          await page
            .getByText(
              "OpenBot did not hear back from the local installation.",
              { exact: true },
            )
            .count(),
        ).toBe(0);
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      } finally {
        await page.close();
      }
    }, 45_000);
  }

  // An installation prepared in an earlier session answers its license status at once, even while
  // Install prepares it again, so the person can import before preparation finishes. The read that
  // follows preparation then starts during the import or after it. `order` is what the fake shell
  // saw, so each test proves its own order happened.
  for (const { name, prepMs, importMs, read, order } of [
    {
      name: "starts during the import and answers the old status after it",
      prepMs: 1_500,
      importMs: 2_000,
      read: { ms: 1_800, ending: { status: "missing" } },
      order: [
        "import started",
        "read started",
        "import answered",
        "read answered",
      ],
    },
    {
      name: "starts during the import and fails before it answers",
      prepMs: 1_500,
      importMs: 2_500,
      read: { ms: 200, ending: { fails: UNREADABLE } },
      order: [
        "import started",
        "read started",
        "read answered",
        "import answered",
      ],
    },
    {
      name: "starts after the import and fails",
      prepMs: 4_000,
      importMs: 0,
      read: { ms: 200, ending: { fails: UNREADABLE } },
      order: [
        "import started",
        "import answered",
        "read started",
        "read answered",
      ],
    },
    {
      name: "starts after the import and never answers",
      prepMs: 4_000,
      importMs: 0,
      read: { ms: 0, ending: "hangs" as const },
      order: ["import started", "import answered", "read started"],
    },
  ]) {
    test(`a verified import stays when the read after preparation ${name}`, async () => {
      const page = await browser.newPage({
        viewport: { width: 900, height: 750 },
      });
      try {
        await open(page);
        await stage(page, {
          prepMs,
          read,
          imports: [{ ms: importMs, ending: { status: "valid" } }],
        });
        await page
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await importLicense(page);
        const seen = await untilOrder(page, order.length);
        // A read that never answers: past its own 10-second wait.
        if (read.ending === "hangs") {
          await page.waitForTimeout(11_000);
          await settled(page);
        }
        const after = await shown(page);
        console.log(
          `read after preparation ${name}: ${JSON.stringify({ ...after, seen })}`,
        );
        expect(seen).toEqual(order);
        expect(after.statusLines).toContain("Deployment license verified.");
        expect(after.buttons).toContain("Continue");
        expect(after.buttons).not.toContain("Retry");
        for (const said of [
          "The license store could not be read.",
          "OpenBot did not hear back from the local installation.",
        ])
          expect(await page.getByText(said, { exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
      } finally {
        await page.close();
      }
    }, 45_000);
  }

  test("a failed import that stopped a status read offers Retry to read again", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("prepare_installation", {
          mode: "script",
          run: () =>
            new Promise((resolve) => setTimeout(() => resolve(null), 1_500)),
        });
        // Prepared earlier: "missing" at once. The first read after preparation answers late.
        let later = 0;
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "script",
          run: () => {
            const latest = globalThis.__workbench
              ?.calls()
              .filter(({ command }) => command === "prepare_installation")
              .at(-1);
            if (!latest?.settled) return { status: "missing" };
            later += 1;
            return later === 1
              ? new Promise((resolve) =>
                  setTimeout(() => resolve({ status: "missing" }), 3_000),
                )
              : { status: "missing" };
          },
        });
        globalThis.__workbench?.setAnswer("native_operator_license_import", {
          mode: "fail",
          problem: { said: "The license was refused." },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const field = page.getByLabel("Operator-issued license", { exact: true });
      await field.waitFor();
      const readInFlight = () =>
        page.evaluate(() => {
          const calls = globalThis.__workbench?.calls() ?? [];
          const read = calls
            .filter(
              ({ command }) => command === "native_operator_license_status",
            )
            .at(-1);
          return Boolean(
            read &&
              !read.settled &&
              calls.some(
                ({ command, settled }) =>
                  command === "prepare_installation" && settled,
              ),
          );
        });
      let inFlight = false;
      for (let waited = 0; waited < 10_000 && !inFlight; waited += 100) {
        inFlight = await readInFlight();
        if (!inFlight) await page.waitForTimeout(100);
      }
      expect(inFlight).toBe(true);
      await field.fill("isolated-browser-fixture");
      await page.getByRole("button", { name: "Import license" }).click();
      const refused = page.getByText("The license was refused.", {
        exact: true,
      });
      await refused.waitFor();
      // Past the stopped read's late answer: it does not replace the import's problem.
      expect(await untilLatestReadSettles(page)).toBe("resolved");
      await settled(page);
      const after = await shown(page);
      console.log(`after the failed import: ${JSON.stringify(after)}`);
      expect(await refused.count()).toBe(1);
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      expect(await retry.count()).toBe(1);
      await retry.click();
      await retry.waitFor({ state: "hidden", timeout: 5_000 });
      await settled(page);
      await field.waitFor();
      expect((await shown(page)).statusReads).toBe(
        (after.statusReads ?? 0) + 1,
      );
      // The good answer to Retry clears only what a status read said: the refusal stays until
      // the next import.
      expect(await refused.count()).toBe(1);
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a failed import over a verified license shows its problem while a status read is pending", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      // The first import is verified before preparation ends. The read after preparation is still
      // pending when the second import fails, and answers the old status after it.
      await stage(page, {
        prepMs: 3_000,
        read: { ms: 2_500, ending: { status: "missing" } },
        imports: [
          { ms: 0, ending: { status: "valid" } },
          { ms: 300, ending: { fails: REFUSED } },
        ],
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await importLicense(page);
      expect(await untilOrder(page, 3)).toEqual([
        "import started",
        "import answered",
        "read started",
      ]);
      await importLicense(page);
      const seen = await untilOrder(page, 6);
      const after = await shown(page);
      console.log(
        `failed import over a verified license: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual([
        "import started",
        "import answered",
        "read started",
        "import started",
        "import failed",
        "read answered",
      ]);
      expect(await page.getByText(REFUSED, { exact: true }).count()).toBe(1);
      expect(after.buttons).toContain("Retry");
      // The stopped read's late "missing" changes nothing: the license verified earlier stays.
      expect(after.statusLines).toContain("Deployment license verified.");
      expect(after.buttons).toContain("Continue");
      expect(after.licenseField).toBe(1);
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a status read that starts during an import that fails never changes the screen", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await stage(page, {
        prepMs: 1_500,
        read: { ms: 1_500, ending: { status: "expired" } },
        imports: [{ ms: 2_000, ending: { fails: REFUSED } }],
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await importLicense(page);
      const seen = await untilOrder(page, 4);
      const after = await shown(page);
      console.log(
        `read during a failed import: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual([
        "import started",
        "read started",
        "import failed",
        "read answered",
      ]);
      expect(after.statusLines).not.toContain(
        "The saved deployment license has expired.",
      );
      expect(await page.getByText(REFUSED, { exact: true }).count()).toBe(1);
      // That read never counted, so Retry offers to read again, beside the form.
      expect(after.buttons).toContain("Retry");
      expect(after.licenseField).toBe(1);
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a status read that starts after a successful import counts as usual", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await stage(page, {
        prepMs: 3_000,
        read: { ms: 200, ending: { status: "expired" } },
        imports: [{ ms: 0, ending: { status: "valid" } }],
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await importLicense(page);
      const seen = await untilOrder(page, 4);
      const after = await shown(page);
      console.log(
        `read after a successful import: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual([
        "import started",
        "import answered",
        "read started",
        "read answered",
      ]);
      expect(after.statusLines).toContain(
        "The saved deployment license has expired.",
      );
      expect(after.statusLines).not.toContain("Deployment license verified.");
      expect(after.buttons).not.toContain("Continue");
      expect(after.licenseField).toBe(1);
    } finally {
      await page.close();
    }
  }, 45_000);

  test('a status read that answers "preparing" during an import that fails leaves a way on', async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await stage(page, {
        prepMs: 1_500,
        read: { ms: 200, ending: { status: "preparing" } },
        imports: [{ ms: 2_500, ending: { fails: REFUSED } }],
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await importLicense(page);
      const seen = await untilOrder(page, 4);
      const after = await shown(page);
      console.log(
        `"preparing" during a failed import: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual([
        "import started",
        "read started",
        "read answered",
        "import failed",
      ]);
      expect(await page.getByText(REFUSED, { exact: true }).count()).toBe(1);
      expect(after.buttons).toContain("Retry");
      expect(after.licenseField).toBe(1);
      // Retry reads again; its good answer leaves the form and no Retry.
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      expect(await untilOrder(page, 5)).toContain("read again");
      const again = await shown(page);
      expect(again.buttons).not.toContain("Retry");
      expect(again.licenseField).toBe(1);
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a status read that fails during an import that fails keeps its problem and Retry", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await stage(page, {
        prepMs: 1_500,
        read: { ms: 200, ending: { fails: UNREADABLE } },
        imports: [{ ms: 2_500, ending: { fails: REFUSED } }],
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await importLicense(page);
      const seen = await untilOrder(page, 4);
      const after = await shown(page);
      console.log(
        `read failure during a failed import: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual([
        "import started",
        "read started",
        "read answered",
        "import failed",
      ]);
      expect(await page.getByText(REFUSED, { exact: true }).count()).toBe(1);
      expect(await page.getByText(UNREADABLE, { exact: true }).count()).toBe(1);
      expect(after.buttons).toContain("Retry");
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a failed import that stopped no status read offers no Retry", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await stage(page, {
        prepMs: 0,
        read: { ms: 0, ending: { status: "missing" } },
        imports: [{ ms: 300, ending: { fails: REFUSED } }],
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      // Preparation is over and its status read has answered: no read is in flight.
      expect(await untilOrder(page, "read answered")).toContain("read started");
      expect(await untilLatestReadSettles(page)).toBe("resolved");
      await importLicense(page);
      const seen = await untilOrder(page, "import failed");
      const after = await shown(page);
      console.log(
        `failed import, no read stopped: ${JSON.stringify({ ...after, seen })}`,
      );
      // Every read the shell saw had answered before the import started.
      expect(seen.slice(seen.indexOf("import started"))).toEqual([
        "import started",
        "import failed",
      ]);
      expect(seen.indexOf("read answered")).toBeLessThan(
        seen.indexOf("import started"),
      );
      expect(await page.getByText(REFUSED, { exact: true }).count()).toBe(1);
      expect(after.buttons).not.toContain("Retry");
      expect(after.licenseField).toBe(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a status read that fails during a failed import over a verified license adds no problem or Retry", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      // The first import is verified before preparation ends. The second import is still running
      // when the read after preparation starts and fails; then the second import fails.
      await stage(page, {
        prepMs: 3_000,
        read: { ms: 200, ending: { fails: UNREADABLE } },
        imports: [
          { ms: 0, ending: { status: "valid" } },
          { ms: 4_000, ending: { fails: REFUSED } },
        ],
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await importLicense(page);
      expect(await untilOrder(page, 2)).toEqual([
        "import started",
        "import answered",
      ]);
      await importLicense(page);
      const seen = await untilOrder(page, 6);
      const after = await shown(page);
      console.log(
        `read failure during a failed import over a verified license: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual([
        "import started",
        "import answered",
        "import started",
        "read started",
        "read answered",
        "import failed",
      ]);
      expect(await page.getByText(REFUSED, { exact: true }).count()).toBe(1);
      // A read that fails beside a verified license is only logged.
      expect(await page.getByText(UNREADABLE, { exact: true }).count()).toBe(0);
      expect(after.statusLines).toContain("Deployment license verified.");
      expect(after.buttons).toContain("Continue");
      expect(after.buttons).not.toContain("Retry");
      expect(after.licenseField).toBe(1);
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a status read that times out during an import, then answers, leaves no timeout problem when the import fails", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      // The read after preparation starts during the import, passes its 10-second wait, then
      // answers. The import fails after that.
      await stage(page, {
        prepMs: 1_500,
        read: { ms: 11_000, ending: { status: "missing" } },
        imports: [{ ms: 13_500, ending: { fails: REFUSED } }],
      });
      await noteTimeouts(page);
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await importLicense(page);
      const seen = await untilOrder(page, "import failed");
      const after = await shown(page);
      console.log(
        `read timed out then answered during a failed import: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual([
        "import started",
        "read started",
        "read timed out",
        "read answered",
        "import failed",
      ]);
      expect(await page.getByText(REFUSED, { exact: true }).count()).toBe(1);
      // The read did answer, so its timeout is out of date.
      expect(
        await page
          .getByText("OpenBot did not hear back from the local installation.", {
            exact: true,
          })
          .count(),
      ).toBe(0);
      // Its answer came during the import, so it never counted: Retry reads again.
      expect(after.buttons).toContain("Retry");
      expect(after.licenseField).toBe(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  test('a status read that answers "preparing" after preparation completed offers Retry, not the form', async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await stage(page, {
        prepMs: 1_500,
        read: { ms: 200, ending: { status: "preparing" } },
        imports: [{ ms: 0, ending: { status: "valid" } }],
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const seen = await untilOrder(page, "read answered");
      const after = await shown(page);
      console.log(
        `"preparing" after preparation completed: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual(["read started", "read answered"]);
      expect(
        await page
          .getByText(
            "OpenBot could not verify the prepared native installation.",
            { exact: true },
          )
          .count(),
      ).toBe(1);
      expect(after.buttons).toContain("Retry");
      expect(after.licenseField).toBe(0);
      // Retry's "missing" shows the form, with no problem and no Retry.
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      expect(await untilOrder(page, "read again")).toContain("read again");
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
      const again = await shown(page);
      expect(again.buttons).not.toContain("Retry");
      expect(
        await page
          .getByText(
            "OpenBot could not verify the prepared native installation.",
            { exact: true },
          )
          .count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  }, 45_000);

  test("a status read that answers after its 10-second wait still counts", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await stage(page, {
        prepMs: 1_500,
        read: { ms: 12_500, ending: { status: "missing" } },
        imports: [{ ms: 0, ending: { status: "valid" } }],
      });
      await noteTimeouts(page);
      await page.getByRole("button", { name: "Install", exact: true }).click();
      const silence = page.getByText(
        "OpenBot did not hear back from the local installation.",
        { exact: true },
      );
      expect(await untilOrder(page, "read timed out")).toEqual([
        "read started",
        "read timed out",
      ]);
      await silence.waitFor();
      await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
      const seen = await untilOrder(page, "read answered");
      const after = await shown(page);
      console.log(
        `read answered after its wait: ${JSON.stringify({ ...after, seen })}`,
      );
      expect(seen).toEqual(["read started", "read timed out", "read answered"]);
      expect(await silence.count()).toBe(0);
      expect(after.buttons).not.toContain("Retry");
      expect(after.licenseField).toBe(1);
    } finally {
      await page.close();
    }
  }, 45_000);

  /**
   * Reported on the native Self-Contained build on a Mac: the window could not be dragged from
   * anywhere on this step. The title bar is an overlay with no title text, so the page names its
   * own handles (`dragRegions.ts`). A press in the window's top strip, beside the window's buttons
   * and across the page, must land where Tauri's drag script (tauri 2, window/scripts/drag.js)
   * moves the window from.
   */
  test("the window's top strip drags the window on a Mac", async () => {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 800 },
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    });
    try {
      await open(page);
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "value",
          value: { status: "missing" },
        });
      });
      await page.getByRole("button", { name: "Install", exact: true }).click();
      await page
        .getByLabel("Operator-issued license", { exact: true })
        .waitFor();
      await settled(page);
      const points: [number, number][] = [];
      for (const y of [12, 30, 48])
        for (const x of [110, 300, 500, 700, 900]) points.push([x, y]);
      const missed = await page.evaluate((at) => {
        const DRAG = "data-tauri-drag-region";
        const CONTROL_TAGS = new Set([
          "A",
          "BUTTON",
          "INPUT",
          "SELECT",
          "TEXTAREA",
          "LABEL",
          "SUMMARY",
        ]);
        // As Tauri's drag script decides a press: from the element pressed outward.
        const drags = (target: Element | null) => {
          for (let el = target; el; el = el.parentElement) {
            const attr = el.getAttribute(DRAG);
            if (attr === "false") return false;
            if (attr === "deep") return true;
            if ((attr === "" || attr === "true") && el === target) return true;
            if (CONTROL_TAGS.has(el.tagName)) return false;
          }
          return false;
        };
        return at
          .filter(([x, y]) => !drags(document.elementFromPoint(x, y)))
          .map(([x, y]) => {
            const hit = document.elementFromPoint(x, y);
            return `${x},${y} ${hit?.tagName.toLowerCase()}.${hit?.className}`;
          });
      }, points);
      console.log(
        `top-strip presses that do not drag: ${JSON.stringify(missed)}`,
      );
      expect(missed).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the connected path never requests an operator license", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 750 },
    });
    try {
      await open(page);
      await page.evaluate(() => {
        globalThis.__workbench?.setAnswer("native_operator_license_status", {
          mode: "value",
          value: { status: "missing" },
        });
      });
      await page.getByRole("button", { name: "Connect to it" }).click();
      await page
        .getByLabel("Your company's OpenBot address", { exact: true })
        .waitFor();
      expect(
        await page
          .getByLabel("Operator-issued license", { exact: true })
          .count(),
      ).toBe(0);
      expect(
        await page.evaluate(() =>
          globalThis.__workbench
            ?.calls()
            .some(
              ({ command }) => command === "native_operator_license_status",
            ),
        ),
      ).toBe(false);
    } finally {
      await page.close();
    }
  }, 30_000);
});
