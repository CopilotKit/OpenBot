import { afterAll, beforeAll, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { parse } from "yaml";
import type {
  AiConnection,
  AiConnectionEntry,
  PersonalAiConnection,
} from "@/lib/api/generated/model";
import {
  GetAiConnectionResponse,
  GetModelCatalogueResponse,
  GetPersonalAiConnectionResponse,
  ListAiConnectionsResponse,
  ListPersonalAiConnectionsResponse,
} from "@/lib/api/generated/models/models.zod";
import { GetModelUsageResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { expectSettled } from "../../tests/support/settled-read";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  engines,
  HeldServer,
  ORGANIZATION,
  openScreen,
  shoot,
  THEMES,
} from "./press-at-once.harness";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(60_000);

/**
 * A person's own AI is listed the same, every one of it, on every screen that lists it.
 *
 * FOUND 1 JAN 2027: on OpenBot Cloud, with the organization on an Anthropic API key and a person's
 * own Claude plan and ChatGPT plan, Admin → AI providers listed only the Claude plan (the one a run
 * with no pick uses) while Settings → AI providers listed both. Each now reads one source.
 *
 * Both screens, side by side, in a real browser: the links under Your AI, one per connection of
 * their own, name the same providers.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/own-ai-listed-everywhere-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved, light and dark, desktop and phone.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const CURRENT = `${ORGANIZATION}/ai-connection`;
const LIST = `${ORGANIZATION}/ai-connections`;
const PERSONAL = `${ORGANIZATION}/people/me/ai-connection`;
const PERSONAL_LIST = `${ORGANIZATION}/people/me/ai-connections`;
const MODEL_CATALOGUE = `${ORGANIZATION}/model-catalogue`;
const MODEL_USAGE = `${ORGANIZATION}/model-usage`;

type Example = { value: Record<string, unknown> };
const spec = parse(
  readFileSync(
    join(import.meta.dir, "..", "..", "api", "openapi.yaml"),
    "utf8",
  ),
) as { components: { examples: Record<string, Example> } };
function example(name: string): Record<string, unknown> {
  const found = spec.components.examples[name]?.value;
  if (!found) throw new Error(`the spec has no ${name} example`);
  return structuredClone(found);
}

function entry(
  provider: "openai" | "anthropic",
  login: "plan" | "api-key",
  isDefault: boolean,
): AiConnectionEntry {
  return ListAiConnectionsResponse.parse({
    connections: [
      {
        ...example("AiConnectionEntryExample"),
        id: provider,
        provider,
        login,
        isDefault,
      },
    ],
    signIns: [],
    nextCursor: null,
  }).connections[0] as AiConnectionEntry;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/**
 * OpenBot Cloud as these two screens ask it, at the spec's addresses and shapes: the organization on
 * an Anthropic API key; the person with a Claude plan, their default, and a ChatGPT plan beside it.
 */
class Server extends HeldServer {
  organization = GetAiConnectionResponse.parse({
    ...example("AiConnectionExample"),
    provider: "anthropic",
    login: "api-key",
    keySet: true,
    ready: true,
    editable: true,
  }) as AiConnection;
  organizationList = [entry("anthropic", "api-key", true)];
  personal = GetPersonalAiConnectionResponse.parse({
    ...example("PersonalAiConnectionExample"),
    connection: {
      ...(example("PersonalAiConnectionExample").connection as object),
      provider: "anthropic",
      login: "plan",
    },
    uses: "personal",
    available: true,
    organization: { ready: true, provider: "anthropic" },
  }) as PersonalAiConnection;
  personalList = [
    entry("anthropic", "plan", true),
    entry("openai", "plan", false),
  ];

  write(): Response | undefined {
    return undefined;
  }

  read(url: URL): Response | undefined {
    const path = url.pathname;
    if (path === DEPLOYMENT_PATH)
      return deploymentResponse({ edition: "team" });
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "dana",
          name: "Dana Whitfield",
          email: "dana.whitfield@northwind.example",
          role: "admin",
        },
        version: "v1.4.3",
      });
    if (path === CURRENT)
      return json(200, GetAiConnectionResponse.parse(this.organization));
    if (path === PERSONAL)
      return json(200, GetPersonalAiConnectionResponse.parse(this.personal));
    for (const [at, connections] of [
      [LIST, this.organizationList],
      [PERSONAL_LIST, this.personalList],
    ] as const)
      if (path === at)
        return json(
          200,
          (at === LIST
            ? ListAiConnectionsResponse
            : ListPersonalAiConnectionsResponse
          ).parse({
            connections,
            signIns: at === LIST ? [] : ["openai", "anthropic"],
            nextCursor: null,
          }),
        );
    if (path === MODEL_CATALOGUE)
      return json(
        200,
        GetModelCatalogueResponse.parse({
          provider: "anthropic",
          source: "claude",
          exposure: "all",
          default: "claude-sonnet-5",
          models: [
            {
              id: "claude-sonnet-5",
              label: "Claude Sonnet 5",
              vendor: "anthropic",
            },
          ],
          choosable: true,
          listed: true,
          imageModels: [],
          imageModel: null,
        }),
      );
    if (path === MODEL_USAGE)
      return json(
        200,
        GetModelUsageResponse.parse({ days: 30, summary: [], recent: [] }),
      );
    return undefined;
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("own-ai-listed-everywhere.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

function browserFor(engine: string): Browser {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  return browser;
}

/** The providers Your AI links to as the person's own, each by its provider page's address. */
function ownProviders(page: Page, screen: string) {
  return page.evaluate((screen) => {
    const heading = [...document.querySelectorAll("h1,h2,h3")].find(
      (one) => one.textContent?.trim() === "Your AI",
    );
    const section = heading?.closest("section");
    if (!section) return [];
    return [...section.querySelectorAll("a[href]")]
      .map((link) => new URL(link.getAttribute("href") ?? "", location.href))
      .filter(
        (href) =>
          href.pathname.startsWith(`${screen}/`) &&
          !href.pathname.endsWith("/new") &&
          href.searchParams.get("owner") === "personal",
      )
      .map((href) => href.pathname.slice(screen.length + 1))
      .sort();
  }, screen);
}

const SCREENS = ["/settings/providers", "/admin/providers"] as const;

describe.skipIf(!asked)(
  "a person's own AI, on every screen that lists it",
  () => {
    for (const engine of engines) {
      test(`Settings and Admin → AI providers both list the Claude plan and the ChatGPT plan, in ${engine}`, async () => {
        for (const screen of SCREENS) {
          const server = new Server();
          const page = await openScreen({
            browser: browserFor(engine),
            script,
            server,
            path: screen,
            ready: "Your AI",
          });
          try {
            await expectSettled(() => ownProviders(page, screen)).toEqual([
              "anthropic",
              "openai",
            ]);
          } finally {
            server.releaseAll();
            await page.close();
          }
        }
      }, 60_000);

      test.skipIf(!process.env.OPENBOT_APP_SHOTS)(
        `screenshots of both screens, light and dark, desktop and phone, in ${engine}`,
        async () => {
          for (const theme of THEMES)
            for (const screen of SCREENS) {
              const server = new Server();
              const page = await openScreen({
                browser: browserFor(engine),
                script,
                server,
                path: screen,
                ready: "Your AI",
                theme,
              });
              const name = `own-ai-${screen.split("/")[1]}-${engine}-${theme}`;
              try {
                await expectSettled(() => ownProviders(page, screen)).toEqual([
                  "anthropic",
                  "openai",
                ]);
                await shoot(page, `${name}-desktop`);
                await page.setViewportSize({ width: 390, height: 844 });
                await shoot(page, `${name}-phone`);
              } finally {
                server.releaseAll();
                await page.close();
              }
            }
        },
        120_000,
      );
    }
  },
);
