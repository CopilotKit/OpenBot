import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Page } from "playwright-core";
import { answerAccountMenu } from "./accounts-api";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  type ApiRequest,
  adminFrame,
  asked,
  deferred,
  engines,
  presses,
  type Theme,
} from "./app-presses-harness";
import { APPS_PATH, answerAppsApi, appBody } from "./apps-api";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * ADD CUSTOM MCP WAITS FOR WHAT DECIDES WHO THE SERVER IS FOR, IN A REAL BROWSER.
 *
 * An admin who pressed Add before OpenBot had said what it can do (the deployment's capabilities)
 * sent no visibility, which the server reads as everyone for an admin. Here the deployment's answer
 * is held: the button is disabled and busy, Enter in a field adds nothing, and once it is answered
 * the form offers Just me, chosen, and sends it. Each state is saved light and dark, wide and phone.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/add-server-audience-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each state is saved as add-server-<state>-<width>-<engine>-<theme>.png.
 */

const ADD = 'button[type="submit"]';
const WIDE = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

/** The API, as the server answers an admin of a team OpenBot, with the deployment held. */
function api(deploymentHeld: Promise<void>) {
  const creates: Record<string, unknown>[] = [];
  const answer = async (request: ApiRequest) => {
    const path = request.url.pathname;
    if (request.method === "GET" && path.endsWith("/deployment"))
      await deploymentHeld;
    const frame = adminFrame(request);
    if (frame) return frame;
    if (path === APPS_SETTING_PATH) return appsSettingResponse(true);
    if (request.method === "POST" && path === APPS_PATH) {
      const body = request.body ?? {};
      creates.push(body);
      return Response.json(
        appBody({
          id: "figma",
          title: String(body.title),
          url: String(body.url),
          provenance: "custom",
          signIn: false,
          // Left out, everyone for an admin, as createApp decides it.
          visibility: body.visibility === "private" ? "private" : "public",
        }),
        { status: 201 },
      );
    }
    return (
      answerAppsApi(request.url.href, { method: request.method }, {}) ??
      answerAccountMenu(request.method, path)
    );
  };
  return { answer, creates };
}

const harness = presses();
beforeAll(harness.setUp, 120_000);
afterAll(harness.tearDown);

async function shots(page: Page, state: string, engine: string, theme: Theme) {
  for (const [name, size] of [
    ["wide", WIDE],
    ["phone", PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await harness.ready(page, { heldReads: state === "loading" });
    await harness.shot(page, `add-server-${state}-${name}`, engine, theme);
  }
  await page.setViewportSize(WIDE);
}

describe.skipIf(!asked)("Add custom MCP waits for who it's for", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      test(`held until loaded, then just the admin by default, in ${engine}, ${theme}`, async () => {
        const deployment = deferred();
        const server = api(deployment.held);
        const { page } = await harness.open(
          "/connections/new",
          engine,
          theme,
          server.answer,
        );
        try {
          const name = page.getByLabel("Name");
          await name.waitFor({ state: "attached" });
          await name.fill("Figma");
          await page
            .getByLabel("Server address")
            .fill("https://mcp.figma.com/mcp");
          await shots(page, "loading", engine, theme);
          // Not loaded: the press waits, said to assistive technology, and Enter adds nothing.
          await expectSettled(() =>
            page.locator(ADD).getAttribute("aria-busy"),
          ).toBe("true");
          await expectSettled(() => page.locator(ADD).isDisabled()).toBe(true);
          await page.getByLabel("Server address").press("Enter");
          await harness.ready(page, { heldReads: true });
          expect(server.creates).toEqual([]);

          deployment.release();
          const justMe = page.getByRole("radio", { name: /^Just me/ });
          // Attached, not visible: the choice has no size until the page is styled for it.
          await justMe.waitFor({ state: "attached" });
          await harness.ready(page);
          await expectSettled(() => justMe.getAttribute("aria-checked")).toBe(
            "true",
          );
          await expectSettled(() =>
            page.locator(ADD).getAttribute("aria-busy"),
          ).toBeNull();
          await shots(page, "loaded", engine, theme);
          await page.locator(ADD).click();
          await expectSettled(() => server.creates.length).toBe(1);
          expect(server.creates[0]?.visibility).toBe("private");
        } finally {
          deployment.release();
          await page.close();
        }
      }, 60_000);
});
