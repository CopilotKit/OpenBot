/**
 * Connect your AI on the phone (src/connect-ai.tsx), drawn for real: the screen, its rows and the read behind it
 * (src/setup-api.ts `readAiState`), through the generated client and the phone's own query cache, against a stand-in
 * server that answers the person's AI, and the list of all of theirs, in the shapes the API description gives them.
 * Only React Native's own primitives and the packages drawn with them are stood in for, as plain elements.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import appConfig from "../../app.config";
import type {
  AiConnection,
  AiConnectionEntry,
  AiConnectionPage,
  PersonalAiConnection,
} from "../../src/api/generated/model";

const entry = (
  provider: string,
  isDefault: boolean,
  extra: Partial<AiConnectionEntry> = {},
): AiConnectionEntry => ({
  id: provider,
  provider,
  login: "plan",
  model: null,
  endpointHost: null,
  isDefault,
  ready: true,
  problem: null,
  connectedAt: "2026-12-01T09:00:00.000Z",
  sharedSignIn: null,
  ...extra,
});

/** The person's own connections, as the server holds them. */
let own: AiConnectionEntry[] = [];
/** Which AI their runs use (getPersonalAiConnection `uses`). */
let uses = "personal";
/** How the server answers the list: as it does today, from before the list, or failing. */
let list: "served" | "missing" | "failing" = "served";
let listReads = 0;

const problem = (status: number, code: string) =>
  Response.json(
    { title: code, detail: code, code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    const person = "/api/v2/organizations/org_work/people/me";
    if (pathname === `${person}/ai-connection`) {
      const main = own.find((one) => one.isDefault);
      const connection: AiConnection = {
        provider: main?.provider ?? null,
        login: main?.login ?? null,
        model: main?.model ?? null,
        endpointHost: main?.endpointHost ?? null,
        keySet: main !== undefined,
        ready: main?.ready ?? false,
        source: main ? "stored" : "none",
        editable: true,
        saved: [],
        changedAt: main?.connectedAt ?? null,
        sharedSignIn: null,
      };
      return Response.json({
        connection,
        organization: { ready: uses === "organization", provider: "openai" },
        uses,
        required: true,
        available: true,
        signIns: ["openai", "anthropic"],
      } satisfies PersonalAiConnection);
    }
    if (pathname === `${person}/ai-connections` && list !== "missing") {
      listReads += 1;
      if (list === "failing") return problem(500, "INTERNAL_ERROR");
      return Response.json({
        connections: own,
        nextCursor: null,
        signIns: ["openai", "anthropic"],
      } satisfies AiConnectionPage);
    }
    return problem(404, "NOT_FOUND");
  },
});

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

type Drawn = {
  accessibilityLabel?: string;
  accessibilityRole?: string;
  children?: ReactNode;
};
const drawnAs = (tag: string) => (props: Drawn) =>
  createElement(
    tag,
    { role: props.accessibilityRole, "aria-label": props.accessibilityLabel },
    props.children,
  );
const box = drawnAs("div");
const nothing = () => null;
mock.module("react-native", () => ({
  ActivityIndicator: box,
  Linking: { openURL: async () => {} },
  Platform: { OS: "ios", select: (from: { ios?: unknown }) => from.ios },
  Pressable: drawnAs("button"),
  Text: drawnAs("span"),
  View: box,
}));
mock.module("uniwind", () => ({
  useCSSVariable: () => "",
  useResolveClassNames: () => ({}),
  useUniwind: () => ({ theme: "light" }),
}));
mock.module("react-native-svg", () => ({ SvgXml: nothing }));
mock.module("heroui-native/button", () => ({
  Button: Object.assign(drawnAs("button"), { Label: drawnAs("span") }),
}));
mock.module("heroui-native/description", () => ({ Description: box }));
mock.module("heroui-native/input", () => ({ Input: nothing }));
mock.module("heroui-native/label", () => ({ Label: box }));
mock.module("heroui-native/separator", () => ({ Separator: nothing }));
mock.module("heroui-native/text-field", () => ({ TextField: box }));
// The glyphs draw with react-native-svg: a name is enough here.
const glyph = () => createElement("i");
mock.module("../../src/icons", () => ({
  IconAlertCircle: glyph,
  IconAlertTriangle: glyph,
  IconCheck: () => createElement("i", { "data-check": "" }),
  IconChevronDown: glyph,
  IconChevronLeft: glyph,
  IconChevronRight: glyph,
  IconChevronUp: glyph,
  IconInfoCircle: glyph,
  IconPlug: glyph,
}));
mock.module("../../src/share-details", () => ({
  useShareDetails: () => () => {},
}));
// Pages this list opens, not the list.
mock.module("../../src/ai-sign-in-panel", () => ({ AiSignInPanel: nothing }));
mock.module("../../src/menu-row", () => ({ MenuRow: nothing }));
// The library's index loads every component there is; these are the real ones this screen draws.
const { Icon } = await import("../../src/components/icon");
const { Notice } = await import("../../src/components/notice");
const { Row, Rows } = await import("../../src/components/rows");
const { Text } = await import("../../src/components/text");
mock.module("../../src/components", () => ({
  Icon,
  Notice,
  PrimaryButton: drawnAs("button"),
  Row,
  Rows,
  Text,
}));

const { QueryClientProvider } = await import("@tanstack/react-query");
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { readAiState } = await import("../../src/setup-api");
const { ConnectAi } = await import("../../src/connect-ai");

/** Read the person's AI as the screen does, into the cache the screen draws from. */
const read = () =>
  queryClient.fetchQuery({
    queryKey: ["aiConnection"],
    queryFn: readAiState,
    staleTime: 0,
    retry: false,
  });
const draw = () =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ConnectAi),
    ),
  );
/** The rows drawn as connected: what each is called, and whether it has the check and the word Default. */
function connected(html: string) {
  return [
    ...html.matchAll(
      /<button role="button" aria-label="([^"]*)">(.*?)<\/button>/g,
    ),
  ]
    .map(([, name = "", inside = ""]) => ({
      name,
      check: inside.includes("data-check"),
      isDefault: inside.includes(">Default<"),
    }))
    .filter((row) => row.check || row.name.includes("connected"));
}

beforeEach(() => {
  queryClient.clear();
  own = [entry("anthropic", true), entry("openai", false)];
  uses = "personal";
  list = "served";
  listReads = 0;
  setSignedInPerson("ada");
});
afterAll(() => {
  queryClient.clear();
  server.stop(true);
});

test("every provider the person connected has a check, and the default says so", async () => {
  await read();
  expect(connected(draw())).toEqual([
    { name: "OpenAI, connected", check: true, isDefault: false },
    { name: "Anthropic, connected, default", check: true, isDefault: true },
  ]);
});

test("one connected behind Show more is in view", async () => {
  own = [entry("anthropic", true), entry("bedrock", false)];
  await read();
  expect(connected(draw()).map((row) => row.name)).toEqual([
    "Anthropic, connected, default",
    "Amazon Bedrock, connected",
  ]);
});

test("a server from before the list shows the one connection it answers, as before", async () => {
  list = "missing";
  await read();
  expect(connected(draw())).toEqual([
    { name: "Anthropic, connected", check: true, isDefault: false },
  ]);
});

test("a list that fails is a failure, never a provider shown as not connected", async () => {
  list = "failing";
  await expect(read()).rejects.toThrow();
  expect(listReads).toBe(1);
  // Read before and failing now, as after connecting one more: what was read stays, and the screen says it failed.
  list = "served";
  own = [entry("anthropic", true)];
  await read();
  list = "failing";
  await expect(read()).rejects.toThrow();
  const html = draw();
  expect(connected(html)).toHaveLength(1);
  expect(html).toContain('role="alert"');
});

test("the organization's AI is said to be the organization's, and is no provider of the person's own", async () => {
  own = [];
  uses = "organization";
  await read();
  const html = draw();
  expect(connected(html)).toEqual([]);
  expect(html).toContain("your organization set up");
});

test("a row says nothing of the connection but its provider and its state", async () => {
  own = [
    entry("anthropic", true),
    entry("openai-compatible", false, {
      login: "endpoint",
      model: "private-model",
      endpointHost: "ai.example.com",
    }),
  ];
  await read();
  const html = draw();
  expect(connected(html)).toHaveLength(2);
  expect(html).not.toContain("private-model");
  expect(html).not.toContain("ai.example.com");
});
