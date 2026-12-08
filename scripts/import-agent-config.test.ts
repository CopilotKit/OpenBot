import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  Api,
  apply,
  chunk,
  type Plan,
  publicHttpsUrl,
  scan,
  splitFrontMatter,
  summarize,
  toSlug,
} from "./import-agent-config";

let home: string;
const SECRETS = [
  "ghp_SECRETSECRET",
  "sk-ant-SECRET",
  "Bearer hunter2",
  "codex-secret-token",
  "oauth-access",
];

function put(rel: string, text: string) {
  const p = join(home, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "import-agent-config-"));
  put(".claude/CLAUDE.md", "Always answer in British English.");
  put(
    ".claude/.credentials.json",
    JSON.stringify({ claudeAiOauth: { accessToken: "oauth-access" } }),
  );
  put(
    ".claude/skills/pr-review/SKILL.md",
    "---\nname: pr-review\ndescription: Review a pull request for bugs.\n---\nRead the diff and list bugs.",
  );
  put(".claude/skills/pr-review/checklist.md", "- tests");
  put(".claude/skills/empty/SKILL.md", "---\nname: empty\n---\n");
  put(
    ".claude/commands/fix-issue.md",
    "---\ndescription: Fix a GitHub issue\n---\nFix issue $ARGUMENTS.",
  );
  put(".claude/commands/frontend/component.md", "Make a component.");
  put(
    ".claude/agents/researcher.md",
    "---\nname: researcher\ndescription: Researches a topic. Cites sources.\ntools: Read, WebFetch\n---\nYou research topics thoroughly.",
  );
  put(".claude/rules/testing.md", "Run tests before you commit.");
  put(
    ".claude/projects/-Users-jo-code-app/memory/MEMORY.md",
    "- [prefs](prefs.md)",
  );
  put(
    ".claude/projects/-Users-jo-code-app/memory/prefs.md",
    "---\nname: prefs\ndescription: Jo prefers bun over npm.\n---\nUse bun for every install.",
  );
  put(
    ".claude/settings.json",
    JSON.stringify({
      hooks: { Stop: [] },
      permissions: { allow: ["Bash(ls)"] },
      env: { KEY: "sk-ant-SECRET" },
    }),
  );
  put(
    ".claude.json",
    JSON.stringify({
      mcpServers: {
        linear: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: "Bearer hunter2" },
        },
        github: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-github"],
          env: { GITHUB_TOKEN: "ghp_SECRETSECRET" },
        },
        local: { url: "http://localhost:3000/mcp" },
        keyed: { url: "https://mcp.example.com/mcp?api_key=ghp_SECRETSECRET" },
      },
      projects: {
        "/Users/jo/code/app": {
          mcpServers: { linear2: { url: "https://mcp.linear.app/mcp" } },
        },
      },
    }),
  );
  put(".codex/AGENTS.md", "Prefer small diffs.");
  put(".codex/auth.json", JSON.stringify({ token: "codex-secret-token" }));
  put(".codex/prompts/fix-issue.md", "Codex's own fix-issue.");
  put(".codex/prompts/explain.md", "Explain $1 simply.");
  put(
    ".codex/config.toml",
    '[mcp_servers.notion]\nurl = "https://mcp.notion.com/mcp"\nbearer_token_env_var = "NOTION"\n[mcp_servers.fs]\ncommand = "npx"\nargs = ["fs"]\n[mcp_servers.fs.env]\nT = "codex-secret-token"\n',
  );
  put(
    ".agents/skills/deploy/SKILL.md",
    "---\nname: deploy\ndescription: Deploy the app.\n---\nRun the deploy.",
  );
  put(
    ".codex/memories/notes.md",
    `${"Remember the staging URL. ".repeat(400)}`,
  );
  put("code/app/CLAUDE.md", "This repo uses bun.");
  put("code/app/.claude/commands/release.md", "Cut a release.");
  put(
    "code/app/.mcp.json",
    JSON.stringify({
      mcpServers: { sentry: { url: "https://mcp.sentry.dev/mcp" } },
    }),
  );
  put("code/app/node_modules/x/CLAUDE.md", "never read");
  put(
    "claude-ai/projects.json",
    JSON.stringify([
      {
        name: "Launch",
        description: "Q1 launch",
        prompt_template: "Be brief.",
        docs: [{ filename: "brief.md", content: "Ship it." }],
      },
    ]),
  );
  put(
    "claude-ai/memories.json",
    JSON.stringify([
      {
        conversations_memory:
          "Jordan runs CopilotKit and lives in San Francisco.",
      },
    ]),
  );
  put("claude-ai/conversations.json", "[]");
});

afterAll(() => rmSync(home, { recursive: true, force: true }));

test("the same notes under several project folders import once; indexes and scraps don't", () => {
  const h = mkdtempSync(join(tmpdir(), "import-dupes-"));
  const note =
    "---\nname: tz\ndescription: Never display UTC.\n---\nAlways render local time.";
  const long = Array.from({ length: 900 }, (_, i) => `word${i}`).join(" ");
  for (const proj of ["-tmp-a", "-tmp-b", "-tmp-c"]) {
    const dir = join(h, ".claude/projects", proj, "memory");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "feedback_tz.md"), note);
    writeFileSync(join(dir, "MEMORY_railway.md"), "# Railway\n- [x](x.md)");
    writeFileSync(join(dir, "feedback_railway_xx.md"), "railway xx");
    writeFileSync(join(dir, "long.md"), long);
  }
  const p = scan({ home: h });
  const mem = p.items.filter((i) => i.kind === "memory");
  expect(
    mem.filter((m) => String(m.body.content).includes("local time")),
  ).toHaveLength(1);
  expect(mem.some((m) => String(m.body.content).startsWith("# Railway"))).toBe(
    false,
  );
  expect(mem.some((m) => m.body.content === "railway xx")).toBe(false);
  const parts = mem.filter((m) => m.source.endsWith("long.md"));
  expect(parts.length).toBeGreaterThan(1);
  expect(
    parts
      .map((m) => m.body.content)
      .join(" ")
      .split(/\s+/),
  ).toEqual(long.split(" "));
  expect(String(parts[0].body.provenance)).toContain("part 1 of");
  rmSync(h, { recursive: true, force: true });
});

test("one note in several project folders keeps its newest copy", () => {
  const h = mkdtempSync(join(tmpdir(), "import-newest-"));
  const old = join(h, ".claude/projects/-tmp-x/memory/note.md");
  const cur = join(h, ".claude/projects/-Users-me/memory/note.md");
  for (const [p, text] of [
    [old, "The deploy runs at 9am every weekday."],
    [cur, "The deploy runs at 10am every weekday."],
  ]) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  utimesSync(old, new Date(2026, 0, 1), new Date(2026, 0, 1));
  const p = scan({ home: h, codeRoot: `${join(h, "nope")},${h}` });
  const mem = p.items.filter((i) => i.kind === "memory");
  expect(mem.map((m) => m.body.content)).toEqual([
    "The deploy runs at 10am every weekday.",
  ]);
  expect(p.skipped.some((s) => s.why.startsWith("older copy"))).toBe(true);
  expect(p.skipped.some((s) => s.what === "code root")).toBe(true);
  rmSync(h, { recursive: true, force: true });
});

test("a short summary by default, every item with --verbose", () => {
  const p = plan();
  const short = summarize(p);
  expect(short).toMatch(/Memories \(\d+ from \d+ files\)/);
  expect(short).toContain("(--verbose for each one)");
  expect(summarize(p, true)).toContain("~/.codex/prompts/fix-issue.md");
});

const plan = (): Plan =>
  scan({
    home,
    codeRoot: join(home, "code"),
    claudeAiExport: join(home, "claude-ai"),
  });

test("finds skills, commands and prompts, with the person's own winning a clash of names", () => {
  const skills = plan().items.filter((i) => i.kind === "skill");
  expect(skills.map((s) => s.key).sort()).toEqual([
    "deploy",
    "explain",
    "fix-issue",
    "frontend-component",
    "pr-review",
    "release",
  ]);
  const fix = skills.find((s) => s.key === "fix-issue");
  expect(fix?.source).toBe("~/.claude/commands/fix-issue.md");
  expect(String(fix?.body.instructions)).toContain("$ARGUMENTS");
  expect(fix?.body.summary).toBe("Fix a GitHub issue");
  expect(
    String(skills.find((s) => s.key === "pr-review")?.body.instructions),
  ).toContain("checklist.md");
  const skipped = plan().skipped;
  expect(
    skipped.some((s) => s.source === "~/.codex/prompts/fix-issue.md"),
  ).toBe(true);
  expect(
    skipped.some(
      (s) => s.what === "skill" && s.why.includes("no instructions"),
    ),
  ).toBe(true);
});

test("turns subagents into private Bots that run on their prompt", () => {
  const bot = plan().items.find((i) => i.kind === "bot");
  expect(bot?.body).toEqual({
    name: "Researcher",
    title: "Researches a topic",
    roleDescription: "You research topics thoroughly.",
    visibility: "private",
    harness: "langgraph-ts",
  });
});

test("joins the global instruction files into standing instructions", () => {
  const ins = plan().items.filter((i) => i.kind === "instructions");
  expect(ins).toHaveLength(1);
  expect(ins[0].body.instructions).toBe(
    "Always answer in British English.\n\nPrefer small diffs.",
  );
});

test("imports topic memory files rather than the index, and splits long memory", () => {
  const mem = plan().items.filter((i) => i.kind === "memory");
  const cc = mem.filter((m) => m.source.includes("projects"));
  expect(cc).toHaveLength(1);
  expect(cc[0].body.content).toBe(
    "Jo prefers bun over npm.\n\nUse bun for every install.",
  );
  expect(cc[0].body.provenance).toBe(
    "Claude Code auto memory, /Users/jo/code/app (prefs.md)",
  );
  const codex = mem.filter((m) => m.source.includes(".codex"));
  expect(codex.length).toBeGreaterThan(1);
  for (const m of codex)
    expect(String(m.body.content).length).toBeLessThanOrEqual(6000);
  expect(mem.some((m) => m.source === "claude.ai memory")).toBe(true);
});

test("adds only public https MCP servers, once, and says why the rest stay", () => {
  const p = plan();
  expect(
    p.items
      .filter((i) => i.kind === "app")
      .map((a) => a.key)
      .sort(),
  ).toEqual([
    "https://mcp.linear.app/mcp",
    "https://mcp.notion.com/mcp",
    "https://mcp.sentry.dev/mcp",
  ]);
  const why = (name: string) =>
    p.skipped.find((s) => s.what === `MCP server ${name}`)?.why ?? "";
  expect(why("github")).toContain("runs as a command");
  expect(why("local")).toContain("not a public https address");
  expect(why("keyed")).toContain("key in it");
  expect(p.skipped.some((s) => s.what === "Stop hook")).toBe(true);
  expect(p.skipped.some((s) => s.what === "permission rules")).toBe(true);
});

test("makes documents of rules, project files and claude.ai projects, and skips node_modules", () => {
  const docs = plan()
    .items.filter((i) => i.kind === "document")
    .map((d) => d.key);
  expect(docs).toContain("Claude Code rule: testing.md");
  expect(docs).toContain("code/app/CLAUDE.md");
  expect(docs).toContain("claude.ai: Launch");
  expect(docs.some((d) => d.includes("node_modules"))).toBe(false);
});

test("never carries a secret in the plan", () => {
  const text = JSON.stringify(plan());
  for (const s of SECRETS) expect(text).not.toContain(s);
});

test("small helpers", () => {
  expect(toSlug("PR Review!")).toBe("pr-review");
  expect(toSlug("x")).toBe("x-x");
  expect(toSlug("a".repeat(60))).toHaveLength(40);
  expect(splitFrontMatter("no front matter").body).toBe("no front matter");
  expect(splitFrontMatter("---\n: : bad\n---\nbody").body).toBe("body");
  expect(chunk("a\n\nb", 10)).toEqual(["a\n\nb"]);
  expect(chunk(`${"a".repeat(8)}\n\n${"b".repeat(8)}`, 10)).toEqual([
    "aaaaaaaa",
    "bbbbbbbb",
  ]);
  expect(publicHttpsUrl("https://10.0.0.1/mcp")).toBeNull();
  expect(publicHttpsUrl("https://user:pw@x.com/mcp")).toBeNull();
  expect(publicHttpsUrl("https://mcp.x.com/mcp")).toBe("https://mcp.x.com/mcp");
});

// ---------- every request against the API's own schemas ----------

const spec = Bun.YAML.parse(
  readFileSync(join(import.meta.dir, "..", "api", "openapi.yaml"), "utf8"),
) as {
  paths: Record<
    string,
    Record<
      string,
      { requestBody?: { content: { "application/json": { schema: unknown } } } }
    >
  >;
  components: { schemas: Record<string, unknown> };
};

type S = Record<string, unknown>;
function resolve(s: S): S {
  let cur = s;
  while (cur.$ref)
    cur = spec.components.schemas[
      String(cur.$ref).split("/").pop() as string
    ] as S;
  return cur;
}
/** Enough of JSON Schema for these request bodies: types, required, closed objects, lengths, patterns, enums, oneOf. */
function errors(schema: S, v: unknown, at = "$"): string[] {
  const s = resolve(schema);
  if (s.oneOf) {
    const ok = (s.oneOf as S[]).filter((o) => errors(o, v, at).length === 0);
    return ok.length === 1 ? [] : [`${at}: matches ${ok.length} of oneOf`];
  }
  if (s.allOf) return (s.allOf as S[]).flatMap((o) => errors(o, v, at));
  const out: string[] = [];
  if (s.const !== undefined && v !== s.const) out.push(`${at}: not ${s.const}`);
  if (s.enum && !(s.enum as unknown[]).includes(v))
    out.push(`${at}: ${v} not in enum`);
  if (s.type === "string" || typeof v === "string") {
    if (typeof v !== "string") return [`${at}: not a string`];
    if (s.maxLength !== undefined && v.length > Number(s.maxLength))
      out.push(`${at}: longer than ${s.maxLength}`);
    if (s.minLength !== undefined && v.trim().length < Number(s.minLength))
      out.push(`${at}: shorter than ${s.minLength}`);
    if (s.pattern && !new RegExp(String(s.pattern), "u").test(v))
      out.push(`${at}: fails ${s.pattern}`);
  }
  if (s.type === "array") {
    if (!Array.isArray(v)) return [`${at}: not an array`];
    if (s.items)
      for (const [i, x] of v.entries())
        out.push(...errors(s.items as S, x, `${at}[${i}]`));
  }
  if (s.type === "object" || s.properties) {
    if (!v || typeof v !== "object" || Array.isArray(v))
      return [`${at}: not an object`];
    const props = (s.properties ?? {}) as Record<string, S>;
    for (const r of (s.required as string[]) ?? [])
      if (!(r in v)) out.push(`${at}.${r}: missing`);
    for (const [k, x] of Object.entries(v)) {
      if (props[k]) out.push(...errors(props[k], x, `${at}.${k}`));
      else if (s.additionalProperties === false)
        out.push(`${at}.${k}: not allowed`);
    }
  }
  return out;
}
function bodySchema(method: string, path: string): S {
  const key = Object.keys(spec.paths).find((p) =>
    new RegExp(`^${p.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(path),
  );
  const op = key ? spec.paths[key][method.toLowerCase()] : undefined;
  if (!op?.requestBody)
    throw new Error(`no ${method} ${path} with a body in api/openapi.yaml`);
  return op.requestBody.content["application/json"].schema as S;
}

test("the schema check refuses what the API would refuse", () => {
  const p = "/api/v2/organizations/default/";
  expect(
    errors(bodySchema("POST", `${p}bots`), {
      name: "x",
      title: "t",
      roleDescription: "r",
      visibility: "private",
      bogus: 1,
    }),
  ).not.toEqual([]);
  expect(
    errors(bodySchema("PUT", `${p}skills/a-b`), { title: "t" }),
  ).not.toEqual([]);
  expect(
    errors(bodySchema("POST", `${p}people/me/memories`), {
      content: "x".repeat(7000),
    }),
  ).not.toEqual([]);
  expect(
    errors(bodySchema("POST", `${p}artifacts`), {
      kind: "nope",
      title: "t",
      content: {},
    }),
  ).not.toEqual([]);
});

test("every request the import sends is one the API accepts", async () => {
  const sent: {
    method: string;
    path: string;
    body: unknown;
    headers: Record<string, string>;
  }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const method = init.method ?? "GET";
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (method === "GET") {
      if (path.endsWith("/bots"))
        return json({ bots: [{ name: "researcher" }], nextCursor: null });
      if (path.endsWith("/apps"))
        return json({
          apps: [{ address: "https://mcp.notion.com/mcp" }],
          nextCursor: null,
        });
      if (path.endsWith("/memories"))
        return json({ memories: [], nextCursor: null });
      if (path.endsWith("/instructions"))
        return json({ instructions: "Be kind." });
      if (path.endsWith("/skills/deploy")) return json({ id: "deploy" });
      return json({ title: "Not found" }, 404);
    }
    sent.push({
      method,
      path,
      body: JSON.parse(String(init.body)),
      headers: init.headers as Record<string, string>,
    });
    return json({}, method === "POST" ? 201 : 200);
  }) as unknown as typeof fetch;

  const results = await apply(
    new Api("https://openbot.test/", "obk_test", "default", fake),
    plan(),
  );
  expect(results.filter((r) => r.outcome === "failed")).toEqual([]);
  // Already there: the Bot by name, the app by address, the skill by command.
  expect(
    results
      .filter((r) => r.outcome === "exists")
      .map((r) => r.item.key)
      .sort(),
  ).toEqual(["deploy", "https://mcp.notion.com/mcp", "researcher"]);
  expect(sent.length).toBeGreaterThan(10);
  for (const r of sent) {
    expect(r.path.startsWith("/api/v2/organizations/default/")).toBe(true);
    expect(r.headers["Idempotency-Key"]).toMatch(/^import-[0-9a-f]{48}$/);
    expect(
      errors(bodySchema(r.method, r.path), r.body, `${r.method} ${r.path}`),
    ).toEqual([]);
  }
  const ins = sent.find((r) => r.path.endsWith("/instructions"));
  expect(ins?.body).toEqual({
    instructions:
      "Be kind.\n\nAlways answer in British English.\n\nPrefer small diffs.",
  });
  const all = JSON.stringify(sent);
  for (const s of SECRETS) expect(all).not.toContain(s);
});
