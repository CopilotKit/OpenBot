// ci-reads: shared/marks/*.svg, .github/published-images.json
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BOT_ENGINE,
  declaredHarness,
  HARNESSES,
  harnessForImage,
  reachedThroughMastra,
  starterSubtitle,
  WEB_HARNESSES,
  withCurrentFrameworkNames,
} from "./harnesses";

test("carries every row the desktop picker offers, in its order", () => {
  expect(HARNESSES.map((h) => h.id)).toEqual([
    "crewai",
    "llamaindex",
    "agno",
    "langgraph",
    "langgraph-ts",
    "google-adk",
    "antigravity",
    "pydantic-ai",
    "microsoft-agent-framework",
    "claude-agent-sdk",
    "openai-agents-sdk",
    "strands",
    "strands-harness",
    "ag2",
    "langroid",
    "mastra",
    "byo-url",
  ]);
});

/*
 * OpenBot runs no OpenAI Agents SDK image of its own any more: a ChatGPT plan is a way to reach the
 * model, and its Bots run on OpenBot's own engine. The row stays because the API spec, which
 * released apps read, still accepts `openai-agents-sdk` as the declared framework of an agent
 * somebody runs themselves, and the server checks a declared framework against this file
 * (`declaredHarness`). So it names no image an installer could run or a release could publish, and
 * nothing offers it.
 */
test("keeps the OpenAI Agents SDK as a declared framework only: no image, offered nowhere", () => {
  const sdk = HARNESSES.find((h) => h.id === "openai-agents-sdk");
  expect(sdk).toMatchObject({
    name: "OpenAI Agents SDK",
    image: null,
    port: null,
    healthPath: null,
    credential: "their-endpoint",
    webCreate: false,
  });
  expect(declaredHarness("openai-agents-sdk")).toBe(sdk);
  expect(WEB_HARNESSES.map((h) => h.id)).not.toContain("openai-agents-sdk");
  // An image reference by the retired engine's name is not one OpenBot publishes.
  expect(
    harnessForImage("ghcr.io/copilotkit/openbot-agent-openai-agents@sha256:0f"),
  ).toBeUndefined();
});

/*
 * A row that names an image is one an installer runs and a release must publish, so the two lists
 * are the same list. A row left naming an image the tree no longer builds (as the OpenAI Agents SDK
 * row would have when its engine was retired) would send the Desktop installer after an image no
 * release has; an image published with no row is one nothing can pick.
 */
test("names exactly the images a release publishes", () => {
  const published = JSON.parse(
    readFileSync(
      join(import.meta.dir, "..", ".github", "published-images.json"),
      "utf8",
    ),
  ) as string[];
  const named = HARNESSES.flatMap(({ image }) => (image ? [image] : []));
  expect([...named].sort()).toEqual([...published].sort());
});

test("leads the web list with the partners people look for, keeping the rest in order", () => {
  expect(WEB_HARNESSES.map((h) => h.id)).toEqual([
    "claude-agent-sdk",
    "google-adk",
    "antigravity",
    "langgraph",
    "crewai",
    "llamaindex",
    "agno",
    "langgraph-ts",
    "pydantic-ai",
    "microsoft-agent-framework",
    "strands",
    "strands-harness",
    "ag2",
    "langroid",
    "mastra",
    "byo-url",
  ]);
});

test("the brands with no usable mark carry none", () => {
  const unmarked = HARNESSES.filter((h) => h.mark === null)
    .map((h) => h.id)
    .sort();
  expect(unmarked).toEqual(["byo-url"]);
});

/*
 * Mastra is the one row a plain AG-UI address cannot stand in for: the server dials it through the
 * `@ag-ui/mastra` bridge. The web create names the framework, and the server proves a Mastra address
 * against Mastra's own API and saves it as a Mastra Bot, so the dialog offers it with the rest.
 */
test("offers Mastra on the web, reached through Mastra's own API", () => {
  const notOfferable = HARNESSES.filter((h) => !h.webCreate).map((h) => h.id);
  // Only the OpenAI Agents SDK, which is kept as a declared framework and names no image.
  expect(notOfferable).toEqual(["openai-agents-sdk"]);
  expect(
    HARNESSES.filter((h) => reachedThroughMastra(h.id)).map((h) => h.id),
  ).toEqual(["mastra"]);
});

test("gives a web-specific summary only where the installer's is false here", () => {
  const rewritten = HARNESSES.filter((h) => h.webSummary !== null).map(
    (h) => h.id,
  );
  expect(rewritten.sort()).toEqual(["byo-url", "claude-agent-sdk"]);
});

/*
 * The web app and the desktop both resolve a mark by globbing this directory, and a glob that
 * matches nothing fails silently: every row simply shows its name, which is also what a brand with
 * no mark legitimately looks like. Only this assertion tells the two apart.
 */
test("every named mark is vendored where both apps look for it", async () => {
  for (const harness of HARNESSES) {
    if (harness.mark === null) continue;
    const file = Bun.file(`${import.meta.dir}/marks/${harness.mark}.svg`);
    expect(await file.exists()).toBe(true);
  }
});

/*
 * LangGraph (TypeScript) is the engine new Bots run on. Its row is fixed by the build contract the
 * engine, the server and the packaging all read: an AG-UI endpoint at the root on 4215, any
 * provider's key, OpenBot's own image, offered on the web like every other row.
 */
test("names the engine new Bots run on, at the image, port and paths it serves", () => {
  expect(DEFAULT_BOT_ENGINE).toBe("langgraph-ts");
  const engine = HARNESSES.find((h) => h.id === DEFAULT_BOT_ENGINE);
  expect(engine).toEqual({
    id: "langgraph-ts",
    name: "LangGraph (TypeScript)",
    summary: expect.any(String),
    webSummary: null,
    image: "agent-langgraph-ts",
    port: 4215,
    healthPath: "/health",
    runPath: "",
    credential: "any-provider",
    maintainer: "first-party",
    mark: "langgraph",
    webCreate: true,
  });
  expect(
    harnessForImage("ghcr.io/copilotkit/openbot-agent-langgraph-ts@sha256:0f"),
  ).toBe(engine);
  // The Python harness keeps its own image: the two are told apart, not matched as a prefix.
  expect(
    harnessForImage("ghcr.io/copilotkit/openbot-agent-langgraph-agui:v1")?.id,
  ).toBe("langgraph");
});

test("CrewAI uses its expected image, health endpoint and port", () => {
  const crewai = HARNESSES.find((h) => h.id === "crewai");
  expect(crewai?.image).toBe("agent-crewai");
  expect(crewai?.healthPath).toBe("/health");
  expect(crewai?.port).toBe(4202);
});

/*
 * Antigravity only ever runs on Gemini: its README says the harness requires a Gemini API key
 * wherever `base_url` points. `any-provider` would let a deployment holding only an OpenAI key
 * install it and get a Bot that cannot answer — the shape of failure `webCreate: false` exists to
 * stop.
 */
test("marks Antigravity as needing Google's key rather than any provider's", () => {
  const antigravity = HARNESSES.find((h) => h.id === "antigravity");
  expect(antigravity?.credential).toBe("google");
  expect(antigravity?.name).toBe("Google Antigravity");
  expect(antigravity?.image).toBe("agent-antigravity");
  expect(antigravity?.port).toBe(4214);
  expect(antigravity?.mark).toBe("antigravity");
  expect(antigravity?.webCreate).toBe(true);
});

test("gives every row a credential the type actually names", () => {
  const known = ["any-provider", "anthropic", "google", "their-endpoint"];
  for (const harness of HARNESSES) {
    expect(known).toContain(harness.credential);
  }
});

/**
 * The Personal Assistant on an install seeded before LangChain was renamed still read "Everyday life.
 * Powered by LangChain (LangGraph)." on its profile, because a starter's subtitle is written once
 * and a Bot whose connection the person saved is never moved again. Its seed now reads the way the
 * starter is seeded today; other subtitles OpenBot wrote read by the current name; the person's own
 * words are not touched.
 */
test("reads a subtitle OpenBot wrote under earlier names the way it writes it now", () => {
  const langchain =
    "Everyday life agent. (powered by a LangChain agent; you can bring your own agent from any stack.)";
  expect(starterSubtitle("LangChain")).toBe(langchain);
  expect(starterSubtitle("AWS Strands")).toBe(
    "Everyday life agent. (powered by an AWS Strands agent; you can bring your own agent from any stack.)",
  );
  for (const seeded of [
    "Everyday life. Powered by LangChain (LangGraph).",
    "Everyday life. Powered by LangGraph.",
    "Everyday life. Powered by LangChain.",
  ]) {
    expect(withCurrentFrameworkNames(seeded)).toBe(langchain);
  }
  expect(
    withCurrentFrameworkNames("Everyday life. Powered by Claude Agent SDK."),
  ).toBe(starterSubtitle("Claude Agent SDK"));
  // A name with its own parentheses reads without them, so the subtitle's never nest.
  const typescript =
    "Everyday life agent. (powered by a LangGraph TypeScript agent; you can bring your own agent from any stack.)";
  expect(starterSubtitle("LangGraph (TypeScript)")).toBe(typescript);
  expect(
    withCurrentFrameworkNames(
      "Everyday life. Powered by LangGraph (TypeScript).",
    ),
  ).toBe(typescript);
  expect(withCurrentFrameworkNames("Powered by LangChain (LangGraph)")).toBe(
    "Powered by LangChain",
  );
  expect(withCurrentFrameworkNames("Errands. Powered by LangGraph.")).toBe(
    "Errands. Powered by LangChain.",
  );
  // Already current, a Bot that runs here, or the person's own words: left as they are.
  for (const title of [
    langchain,
    "Everyday life. Powered by OpenBot.",
    "Everyday life.",
    "Errands. Powered by LangChain.",
    "I like LangGraph for research.",
    "",
  ]) {
    expect(withCurrentFrameworkNames(title)).toBe(title);
  }
});
