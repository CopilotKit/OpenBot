import { expect } from "bun:test";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright-core";
import { validateTenantTheme } from "../../scripts/tenant-theme";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(30_000);

const asked = process.env.OPENBOT_APP_BROWSER === "1";

const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .filter(
    (engine): engine is "chromium" | "webkit" =>
      engine === "chromium" || engine === "webkit",
  );

for (const engine of engines)
  test.skipIf(!asked)(
    `tenant overrides reach computed colors in light and dark (${engine})`,
    async () => {
      const browser =
        engine === "chromium"
          ? await chromium.launch({ channel: "chromium" })
          : await webkit.launch();
      try {
        const page = await browser.newPage();
        const stock = await readFile(
          new URL("../src/theme.css", import.meta.url),
          "utf8",
        );
        const tenant =
          ":root { --primary: #123456; } .dark { --primary: #abcdef; }";
        validateTenantTheme(tenant);
        await page.setContent(
          '<button style="background-color: var(--primary); color: var(--foreground)">Action</button>',
        );
        await page.addStyleTag({ content: stock });
        const button = page.locator("button");
        const foreground = await button.evaluate(
          (element) => getComputedStyle(element).color,
        );
        await page.addStyleTag({ content: tenant });
        expect(
          await button.evaluate(
            (element) => getComputedStyle(element).backgroundColor,
          ),
        ).toBe("rgb(18, 52, 86)");
        expect(
          await button.evaluate((element) => getComputedStyle(element).color),
        ).toBe(foreground);
        await page.evaluate(() =>
          document.documentElement.classList.add("dark"),
        );
        expect(
          await button.evaluate(
            (element) => getComputedStyle(element).backgroundColor,
          ),
        ).toBe("rgb(171, 205, 239)");
      } finally {
        await browser.close();
      }
    },
  );
