#!/usr/bin/env bun
/**
 * Bring what a person built up in Claude Code, Codex and claude.ai into OpenBot, through the public
 * API (/api/v2) and nothing else.
 *
 *   bun scripts/import-agent-config.ts                       # look only: print the plan, change nothing
 *   bun scripts/import-agent-config.ts --plan plan.json      # also write the plan to review or edit
 *   OPENBOT_URL=https://openbot.example.com OPENBOT_API_KEY=obk_... \
 *     bun scripts/import-agent-config.ts --apply             # carry the plan out
 *
 * Options: --home <dir> (default ~), --code-root <dir[,dir]> (folders of repositories to scan
 * for project files, default: none), --claude-ai-export <dir> (an unzipped claude.ai data export), --only
 * skills,memories,instructions,bots,apps,documents, --org <id or slug> (default "default"),
 * --overwrite (rewrite a skill that already has the same command), --plan-in <file> (apply a plan
 * written earlier, after editing it), --verbose (list every item instead of counts).
 *
 * What goes where:
 *   skills, slash commands, Codex prompts      -> skills (the person's own, never the organization's)
 *   ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md     -> standing instructions (added to what is there)
 *   auto memory, subagent memory, Codex memory  -> memories, each with where it came from
 *   subagents (agents/*.md)                     -> private Bots
 *   MCP servers reached at an https address     -> apps added by address, with no key
 *   project CLAUDE.md / AGENTS.md, rules,
 *   output styles, claude.ai projects           -> document artifacts
 * Never read: credential files, session transcripts. Never sent: any key, token, header or env value.
 * Reported but not imported: MCP servers run as a local command, hooks, permission rules.
 *
 * Safe to run again: every write carries an Idempotency-Key made from what it writes, and anything
 * already there (a skill's command, a Bot's name, an app's address, a memory's words) is skipped.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";

export type Kind =
  | "skill"
  | "instructions"
  | "memory"
  | "bot"
  | "app"
  | "document";
export type PlanItem = {
  kind: Kind;
  source: string;
  key: string; // what makes it the same thing twice: a skill's slug, a Bot's name, an app's url
  body: Record<string, unknown>;
};
export type Skipped = { source: string; what: string; why: string };
export type Plan = { items: PlanItem[]; skipped: Skipped[] };

const MAX_FILE = 512 * 1024;
const NEVER_READ = [
  /\.credentials\.json$/,
  /(^|\/)auth\.json$/,
  /(^|\/)\.env(\.|$)/,
  /\.(pem|key)$/,
];
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "target",
  ".venv",
  "venv",
]);
const LIMITS = {
  skillTitle: 120,
  summary: 200,
  memory: 6000,
  botName: 80,
  botTitle: 120,
  bot: 5000,
  appTitle: 60,
  instructions: 4000,
  docTitle: 200,
};

// ---------- reading ----------

function readText(path: string): string | null {
  if (NEVER_READ.some((r) => r.test(path))) return null;
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size > MAX_FILE) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** YAML front matter and the body under it. A file without front matter is all body. */
export function splitFrontMatter(text: string): {
  meta: Record<string, unknown>;
  body: string;
} {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text.trim() };
  let meta: Record<string, unknown> = {};
  try {
    const parsed = Bun.YAML.parse(m[1]);
    if (parsed && typeof parsed === "object")
      meta = parsed as Record<string, unknown>;
  } catch {
    // Front matter that is not YAML is left out; the body still imports.
  }
  return { meta, body: m[2].trim() };
}

export function toSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return s.length >= 2 ? s : `${s || "skill"}-x`;
}

function humanize(name: string): string {
  const words = name.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function clip(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`;
}

function oneLine(v: unknown): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
}

/** Split long text on paragraph breaks into pieces no longer than max. */
export function chunk(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let cur = "";
  for (const para of text.split(/\n{2,}/)) {
    const next = cur ? `${cur}\n\n${para}` : para;
    if (next.length <= max) cur = next;
    else {
      if (cur) out.push(cur);
      cur = "";
      // A paragraph too long on its own: break on lines, then on spaces, never inside a word.
      for (const piece of splitLong(para, max)) out.push(piece);
    }
  }
  if (cur) out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}

function splitLong(text: string, max: number): string[] {
  const out: string[] = [];
  let cur = "";
  const units = text.includes("\n") ? text.split("\n") : text.split(/(?<=\s)/);
  const sep = text.includes("\n") ? "\n" : "";
  for (const u of units) {
    if (u.length > max) {
      if (cur) out.push(cur);
      cur = "";
      if (sep) out.push(...splitLong(u, max));
      else
        for (let i = 0; i < u.length; i += max) out.push(u.slice(i, i + max));
      continue;
    }
    const next = cur ? cur + sep + u : u;
    if (next.length <= max) cur = next;
    else {
      out.push(cur);
      cur = u;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// ---------- scanning ----------

type Ctx = {
  home: string;
  plan: Plan;
  slugs: Map<string, { source: string; body: string }>;
  seenFiles: Set<string>;
  seenMemory: Set<string>;
  label: (p: string) => string;
};

function addSkill(
  ctx: Ctx,
  path: string,
  name: string,
  meta: Record<string, unknown>,
  body: string,
  extra?: string[],
) {
  if (!body)
    return ctx.plan.skipped.push({
      source: ctx.label(path),
      what: "skill",
      why: "it has no instructions",
    });
  const slug = toSlug(
    typeof meta.name === "string" && meta.name ? meta.name : name,
  );
  const earlier = ctx.slugs.get(slug);
  if (earlier)
    return ctx.plan.skipped.push({
      source: ctx.label(path),
      what: `skill /${slug}`,
      why:
        earlier.body.trim() === body.trim()
          ? `identical copy of ${earlier.source}`
          : `differs from ${earlier.source}, which was kept`,
    });
  ctx.slugs.set(slug, { source: ctx.label(path), body });
  let instructions = body;
  if (/\$ARGUMENTS|\$\d\b/.test(body))
    instructions = `When this is run, $ARGUMENTS (and $1, $2 …) stand for what the person typed after the command.\n\n${body}`;
  if (extra?.length)
    instructions += `\n\n(Imported without its supporting files: ${extra.join(", ")}. Add what it needs as apps or memory.)`;
  ctx.plan.items.push({
    kind: "skill",
    source: ctx.label(path),
    key: slug,
    body: {
      title: clip(
        humanize(typeof meta.name === "string" && meta.name ? meta.name : name),
        LIMITS.skillTitle,
      ),
      summary: clip(
        oneLine(meta.description) || oneLine(meta.when_to_use),
        LIMITS.summary,
      ),
      instructions,
      tools: [],
    },
  });
}

/** A folder of skills: each <name>/SKILL.md, with anything else in the folder listed as left behind. */
function scanSkillDir(ctx: Ctx, dir: string) {
  for (const name of listDir(dir)) {
    const skillMd = join(dir, name, "SKILL.md");
    const text = readText(skillMd);
    if (text == null) continue;
    const { meta, body } = splitFrontMatter(text);
    const extra = listDir(join(dir, name)).filter((f) => f !== "SKILL.md");
    addSkill(ctx, skillMd, name, meta, body, extra);
  }
}

/** A folder of single-file commands or prompts: each <name>.md, nested folders as name prefixes. */
function scanCommandDir(ctx: Ctx, dir: string, prefix = "") {
  for (const f of listDir(dir)) {
    const p = join(dir, f);
    if (statSafe(p)?.isDirectory()) scanCommandDir(ctx, p, `${prefix}${f}-`);
    else if (f.endsWith(".md")) {
      const text = readText(p);
      if (text == null) continue;
      const { meta, body } = splitFrontMatter(text);
      addSkill(ctx, p, prefix + f.replace(/\.md$/, ""), meta, body);
    }
  }
}

function statSafe(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function scanAgents(ctx: Ctx, dir: string) {
  for (const f of listDir(dir).filter((x) => x.endsWith(".md"))) {
    const p = join(dir, f);
    const text = readText(p);
    if (text == null) continue;
    const { meta, body } = splitFrontMatter(text);
    const name = clip(
      humanize(
        typeof meta.name === "string" && meta.name
          ? meta.name
          : f.replace(/\.md$/, ""),
      ),
      LIMITS.botName,
    );
    if (!body) {
      ctx.plan.skipped.push({
        source: ctx.label(p),
        what: `Bot ${name}`,
        why: "it has no instructions",
      });
      continue;
    }
    const description =
      oneLine(meta.description) || `Imported from ${ctx.label(p)}`;
    if (body.length > LIMITS.bot)
      ctx.plan.skipped.push({
        source: ctx.label(p),
        what: `part of Bot ${name}`,
        why: `its instructions are longer than ${LIMITS.bot} characters, so the end was cut`,
      });
    ctx.plan.items.push({
      kind: "bot",
      source: ctx.label(p),
      key: name.toLowerCase(),
      body: {
        name,
        title: clip(description.split(/[.!?]/)[0] || name, LIMITS.botTitle),
        // A Bot with no endpoint runs on its role description; instructions are only the starter Bot's.
        roleDescription: clip(body, LIMITS.bot),
        visibility: "private",
        harness: "langgraph-ts",
      },
    });
  }
}

const MIN_MEMORY = 15;

function addMemoryFile(ctx: Ctx, path: string, where: string) {
  let real = path;
  try {
    real = realpathSync(path);
  } catch {}
  if (ctx.seenFiles.has(real)) return;
  ctx.seenFiles.add(real);
  const text = readText(path);
  if (text == null) return;
  const { meta, body } = splitFrontMatter(text);
  const lead = oneLine(meta.description);
  const content = [lead && !body.startsWith(lead) ? lead : "", body]
    .filter(Boolean)
    .join("\n\n")
    .trim();
  if (content.length < MIN_MEMORY) {
    ctx.plan.skipped.push({
      source: ctx.label(path),
      what: "memory",
      why: "too short to be useful",
    });
    return;
  }
  const textKey = content.replace(/\s+/g, " ").toLowerCase();
  if (ctx.seenMemory.has(textKey)) return; // the same note under another project folder
  ctx.seenMemory.add(textKey);
  const pieces = chunk(content, LIMITS.memory);
  for (const [i, piece] of pieces.entries())
    ctx.plan.items.push({
      kind: "memory",
      source: ctx.label(path),
      key: piece.trim(),
      body: {
        content: piece,
        provenance: clip(
          pieces.length > 1
            ? `${where} (${basename(path)}, part ${i + 1} of ${pieces.length})`
            : `${where} (${basename(path)})`,
          500,
        ),
      },
    });
}

/** A memory folder: topic files, and the MEMORY.md index only when there are no topic files. */
function scanMemoryDir(ctx: Ctx, dir: string, where: string) {
  const files = listDir(dir).filter((f) => f.endsWith(".md"));
  // MEMORY.md and MEMORY_<topic>.md are indexes that link to the notes, not notes.
  const topics = files.filter((f) => !/^MEMORY(_.*)?\.md$/.test(f));
  for (const f of topics.length ? topics : files)
    addMemoryFile(ctx, join(dir, f), where);
}

function addDocument(ctx: Ctx, path: string, title: string) {
  const text = readText(path);
  if (text == null || !text.trim()) return;
  ctx.plan.items.push({
    kind: "document",
    source: ctx.label(path),
    key: title,
    body: {
      title: clip(title, LIMITS.docTitle),
      kind: "document",
      content: { markdown: text.trim() },
      note: `Imported from ${ctx.label(path)}`,
    },
  });
}

type McpServer = {
  name: string;
  url?: string;
  command?: string;
  source: string;
};

function mcpFromJson(obj: unknown, source: string): McpServer[] {
  if (!obj || typeof obj !== "object") return [];
  return Object.entries(obj as Record<string, Record<string, unknown>>).map(
    ([name, v]) => ({
      name,
      url: typeof v?.url === "string" ? v.url : undefined,
      command:
        typeof v?.command === "string"
          ? [v.command, ...((v.args as string[]) ?? [])].join(" ")
          : undefined,
      source,
    }),
  );
}

/** An address OpenBot can reach: https, public, with nothing secret in it. */
export function publicHttpsUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (
    /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(
      u.hostname,
    ) ||
    u.hostname.endsWith(".local")
  )
    return null;
  if (u.username || u.password) return null;
  for (const k of [...u.searchParams.keys()])
    if (/key|token|secret|auth|sig/i.test(k)) return null;
  return u.toString();
}

function addMcp(ctx: Ctx, servers: McpServer[], seen: Set<string>) {
  for (const s of servers) {
    const url = s.url ? publicHttpsUrl(s.url) : null;
    if (!url) {
      ctx.plan.skipped.push({
        source: s.source,
        what: `MCP server ${s.name}`,
        why: s.url
          ? "its address is not a public https address OpenBot can reach (or has a key in it)"
          : `it runs as a command on your computer (${clip(s.command ?? "?", 80)}); add its hosted version, or the matching app, on Apps`,
      });
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    ctx.plan.items.push({
      kind: "app",
      source: s.source,
      key: url,
      body: {
        from: "address",
        title: clip(humanize(s.name), LIMITS.appTitle),
        url,
      },
    });
  }
}

function readJson(path: string): unknown {
  const t = readText(path);
  if (t == null) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

function scanProjects(ctx: Ctx, root: string, mcpSeen: Set<string>, depth = 0) {
  if (depth > 6) return;
  const entries = listDir(root);
  const rel = relative(ctx.home, root) || basename(root);
  for (const f of ["CLAUDE.md", "AGENTS.md", "CLAUDE.local.md"])
    if (entries.includes(f) && root !== ctx.home)
      addDocument(ctx, join(root, f), `${rel}/${f}`);
  if (entries.includes(".mcp.json") && root !== ctx.home) {
    const j = readJson(join(root, ".mcp.json")) as {
      mcpServers?: unknown;
    } | null;
    addMcp(
      ctx,
      mcpFromJson(j?.mcpServers, ctx.label(join(root, ".mcp.json"))),
      mcpSeen,
    );
  }
  if (root !== ctx.home) {
    const cc = join(root, ".claude");
    scanSkillDir(ctx, join(cc, "skills"));
    scanCommandDir(ctx, join(cc, "commands"));
    scanAgents(ctx, join(cc, "agents"));
    for (const r of listDir(join(cc, "rules")).filter((x) => x.endsWith(".md")))
      addDocument(ctx, join(cc, "rules", r), `${rel} rule: ${r}`);
    for (const a of listDir(join(cc, "agent-memory")))
      scanMemoryDir(
        ctx,
        join(cc, "agent-memory", a),
        `Claude Code subagent ${a} memory, ${rel}`,
      );
    scanSkillDir(ctx, join(root, ".agents", "skills"));
  }
  for (const e of entries) {
    if (e.startsWith(".") || SKIP_DIRS.has(e)) continue;
    const p = join(root, e);
    if (statSafe(p)?.isDirectory()) scanProjects(ctx, p, mcpSeen, depth + 1);
  }
}

/** claude.ai's data export, unzipped: projects become documents, saved memory becomes memories. */
function scanClaudeAi(ctx: Ctx, dir: string) {
  const projects = readJson(join(dir, "projects.json"));
  if (Array.isArray(projects))
    for (const p of projects as Record<string, unknown>[]) {
      const name = oneLine(p.name) || "Untitled project";
      const parts = [
        p.description ? `${p.description}` : "",
        p.prompt_template
          ? `## Project instructions\n\n${p.prompt_template}`
          : "",
        ...(Array.isArray(p.docs)
          ? (p.docs as Record<string, unknown>[])
          : []
        ).map(
          (d) =>
            `## ${oneLine(d.filename) || "Document"}\n\n${d.content ?? ""}`,
        ),
      ].filter((s) => s.trim());
      if (!parts.length) continue;
      ctx.plan.items.push({
        kind: "document",
        source: `claude.ai project "${name}"`,
        key: `claude.ai: ${name}`,
        body: {
          title: clip(`claude.ai: ${name}`, LIMITS.docTitle),
          kind: "document",
          content: { markdown: `# ${name}\n\n${parts.join("\n\n")}` },
          note: "Imported from a claude.ai export",
        },
      });
    }
  const memories = readJson(join(dir, "memories.json"));
  const texts: string[] = [];
  const collect = (v: unknown) => {
    if (typeof v === "string" && v.trim().length > 20) texts.push(v.trim());
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === "object") Object.values(v).forEach(collect);
  };
  collect(memories);
  for (const t of texts)
    for (const piece of chunk(t, LIMITS.memory))
      ctx.plan.items.push({
        kind: "memory",
        source: "claude.ai memory",
        key: piece,
        body: { content: piece, provenance: "claude.ai memory" },
      });
  if (existsSync(join(dir, "conversations.json")))
    ctx.plan.skipped.push({
      source: "claude.ai export",
      what: "conversations",
      why: "past conversations are not imported",
    });
}

export function scan(opts: {
  home: string;
  codeRoot?: string;
  claudeAiExport?: string;
}): Plan {
  const home = opts.home;
  const plan: Plan = { items: [], skipped: [] };
  const ctx: Ctx = {
    home,
    plan,
    slugs: new Map(),
    seenFiles: new Set(),
    seenMemory: new Set(),
    label: (p) => (p.startsWith(home) ? `~/${relative(home, p)}` : p),
  };
  const mcpSeen = new Set<string>();
  const cc = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const cx = process.env.CODEX_HOME || join(home, ".codex");

  // Standing instructions: the person's own words to every assistant.
  const globals = [
    join(cc, "CLAUDE.md"),
    join(cx, "AGENTS.md"),
    join(cx, "AGENTS.override.md"),
  ]
    .map((p) => ({ p, t: readText(p)?.trim() }))
    .filter((x): x is { p: string; t: string } => !!x.t);
  if (globals.length) {
    const text = globals.map((g) => g.t).join("\n\n");
    if (text.length <= LIMITS.instructions)
      plan.items.push({
        kind: "instructions",
        source: globals.map((g) => ctx.label(g.p)).join(" + "),
        key: "instructions",
        body: { instructions: text },
      });
    else {
      for (const g of globals)
        addDocument(ctx, g.p, `Instructions from ${ctx.label(g.p)}`);
      plan.skipped.push({
        source: globals.map((g) => ctx.label(g.p)).join(" + "),
        what: "standing instructions",
        why: `${text.length} characters is over OpenBot's ${LIMITS.instructions}; imported as documents instead, so shorten them into Settings yourself`,
      });
    }
  }
  for (const r of listDir(join(cc, "rules")).filter((x) => x.endsWith(".md")))
    addDocument(ctx, join(cc, "rules", r), `Claude Code rule: ${r}`);
  for (const s of listDir(join(cc, "output-styles")).filter((x) =>
    x.endsWith(".md"),
  ))
    addDocument(
      ctx,
      join(cc, "output-styles", s),
      `Claude Code output style: ${s}`,
    );

  // Skills and commands, the person's own first, so theirs win a clash of names.
  scanSkillDir(ctx, join(cc, "skills"));
  scanCommandDir(ctx, join(cc, "commands"));
  scanSkillDir(ctx, join(home, ".agents", "skills"));
  scanSkillDir(ctx, join(cx, "skills"));
  scanCommandDir(ctx, join(cx, "prompts"));
  for (const plugin of listDir(join(cc, "plugins", "marketplaces")))
    for (const p of listDir(
      join(cc, "plugins", "marketplaces", plugin, "plugins"),
    )) {
      const base = join(cc, "plugins", "marketplaces", plugin, "plugins", p);
      scanSkillDir(ctx, join(base, "skills"));
      scanCommandDir(ctx, join(base, "commands"));
    }

  scanAgents(ctx, join(cc, "agents"));

  // Memory.
  // Claude Code keeps a memory folder per project folder, so one note often sits in several,
  // some copies older than others. A file name is one note: keep its newest copy.
  const newest = new Map<
    string,
    { path: string; mtime: number; where: string }
  >();
  const older: { path: string; kept: string }[] = [];
  for (const proj of listDir(join(cc, "projects"))) {
    const name = proj.replace(/^-/, "/").replace(/-/g, "/");
    const dir = join(cc, "projects", proj, "memory");
    const files = listDir(dir).filter((f) => f.endsWith(".md"));
    const topics = files.filter((f) => !/^MEMORY(_.*)?\.md$/.test(f));
    for (const f of topics.length ? topics : files) {
      const path = join(dir, f);
      const mtime = statSafe(path)?.mtimeMs ?? 0;
      const cur = newest.get(f);
      const entry = { path, mtime, where: `Claude Code auto memory, ${name}` };
      if (!cur) newest.set(f, entry);
      else if (mtime > cur.mtime) {
        older.push({ path: cur.path, kept: path });
        newest.set(f, entry);
      } else older.push({ path, kept: cur.path });
    }
  }
  for (const m of newest.values()) addMemoryFile(ctx, m.path, m.where);
  for (const o of older)
    plan.skipped.push({
      source: ctx.label(o.path),
      what: "memory",
      why: `older copy of a note kept from ${ctx.label(o.kept)}`,
    });
  for (const a of listDir(join(cc, "agent-memory")))
    scanMemoryDir(
      ctx,
      join(cc, "agent-memory", a),
      `Claude Code subagent ${a} memory`,
    );
  scanMemoryDir(ctx, join(cx, "memories"), "Codex memory");

  // MCP servers.
  const cj = readJson(join(home, ".claude.json")) as {
    mcpServers?: unknown;
    projects?: Record<string, { mcpServers?: unknown }>;
  } | null;
  if (cj) {
    addMcp(ctx, mcpFromJson(cj.mcpServers, "~/.claude.json"), mcpSeen);
    for (const [proj, v] of Object.entries(cj.projects ?? {}))
      addMcp(
        ctx,
        mcpFromJson(v?.mcpServers, `~/.claude.json (${proj})`),
        mcpSeen,
      );
  }
  const toml = readText(join(cx, "config.toml"));
  if (toml) {
    try {
      const t = Bun.TOML.parse(toml) as { mcp_servers?: unknown };
      addMcp(ctx, mcpFromJson(t.mcp_servers, "~/.codex/config.toml"), mcpSeen);
    } catch {
      plan.skipped.push({
        source: "~/.codex/config.toml",
        what: "MCP servers",
        why: "the file could not be read as TOML",
      });
    }
  }

  // What has no place in OpenBot, said rather than dropped.
  const settings = readJson(join(cc, "settings.json")) as {
    hooks?: Record<string, unknown>;
    permissions?: unknown;
  } | null;
  for (const ev of Object.keys(settings?.hooks ?? {}))
    plan.skipped.push({
      source: "~/.claude/settings.json",
      what: `${ev} hook`,
      why: "hooks run scripts on your computer; use approvals or a routine instead",
    });
  if (settings?.permissions)
    plan.skipped.push({
      source: "~/.claude/settings.json",
      what: "permission rules",
      why: "set the equivalent under Approvals",
    });

  for (const root of (opts.codeRoot ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean)) {
    if (!statSafe(root)?.isDirectory())
      plan.skipped.push({
        source: root,
        what: "code root",
        why: "no such folder",
      });
    else scanProjects(ctx, root, mcpSeen);
  }
  if (opts.claudeAiExport) scanClaudeAi(ctx, opts.claudeAiExport);
  return plan;
}

// ---------- applying ----------

export type Result = {
  item: PlanItem;
  outcome: "created" | "exists" | "failed";
  detail?: string;
};

export class Api {
  constructor(
    private base: string,
    private key: string,
    private org: string,
    private fetchFn: typeof fetch = fetch,
  ) {}
  private url(p: string) {
    return `${this.base.replace(/\/+$/, "")}/api/v2/organizations/${encodeURIComponent(this.org)}${p}`;
  }
  async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.key}`,
      Accept: "application/json",
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["Idempotency-Key"] = `import-${createHash("sha256")
        .update(`${method} ${path} ${JSON.stringify(body)}`)
        .digest("hex")
        .slice(0, 48)}`;
    }
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(this.url(path), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        await Bun.sleep(
          Number(res.headers.get("retry-after")) * 1000 || 1000 * 2 ** attempt,
        );
        continue;
      }
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = text;
      }
      return { status: res.status, json };
    }
  }
  async all<T>(path: string, field: string): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | null = null;
    do {
      const sep = path.includes("?") ? "&" : "?";
      const r = await this.call(
        "GET",
        cursor ? `${path}${sep}cursor=${encodeURIComponent(cursor)}` : path,
      );
      if (r.status !== 200)
        throw new Error(`${path} answered ${r.status}: ${problem(r.json)}`);
      const page = r.json as Record<string, unknown>;
      out.push(...((page[field] as T[]) ?? []));
      cursor = (page.nextCursor as string | null) ?? null;
    } while (cursor);
    return out;
  }
}

function problem(json: unknown): string {
  if (json && typeof json === "object") {
    const p = json as Record<string, unknown>;
    return String(p.detail ?? p.title ?? JSON.stringify(json)).slice(0, 300);
  }
  return String(json).slice(0, 300);
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export async function apply(
  api: Api,
  plan: Plan,
  opts: { overwrite?: boolean; log?: (s: string) => void } = {},
): Promise<Result[]> {
  const log = opts.log ?? (() => {});
  const results: Result[] = [];
  const kinds = new Set(plan.items.map((i) => i.kind));
  const have = {
    bots: kinds.has("bot")
      ? new Set(
          (await api.all<{ name: string }>("/bots", "bots")).map((b) =>
            b.name.toLowerCase(),
          ),
        )
      : new Set<string>(),
    apps: kinds.has("app")
      ? new Set(
          (await api.all<{ address: string | null }>("/apps", "apps")).map(
            (a) => a.address ?? "",
          ),
        )
      : new Set<string>(),
    memories: kinds.has("memory")
      ? new Set(
          (
            await api.all<{ content: string }>(
              "/people/me/memories",
              "memories",
            )
          ).map((m) => norm(m.content)),
        )
      : new Set<string>(),
  };
  const done = (
    item: PlanItem,
    outcome: Result["outcome"],
    detail?: string,
  ) => {
    results.push({ item, outcome, detail });
    log(
      `${outcome.padEnd(7)} ${item.kind.padEnd(12)} ${item.kind === "memory" ? clip(item.key, 60) : item.key}${detail ? `: ${detail}` : ""}`,
    );
  };
  for (const item of plan.items) {
    try {
      if (item.kind === "skill") {
        const path = `/skills/${item.key}`;
        if (!opts.overwrite && (await api.call("GET", path)).status === 200)
          done(item, "exists");
        else {
          const r = await api.call("PUT", path, item.body);
          r.status === 200
            ? done(item, "created")
            : done(item, "failed", `${r.status} ${problem(r.json)}`);
        }
      } else if (item.kind === "instructions") {
        const cur = await api.call("GET", "/people/me/instructions");
        const existing = (
          (cur.json as { instructions?: string })?.instructions ?? ""
        ).trim();
        const add = String(item.body.instructions);
        if (existing.includes(add.trim())) done(item, "exists");
        else {
          const merged = existing ? `${existing}\n\n${add}` : add;
          if (merged.length > LIMITS.instructions)
            done(
              item,
              "failed",
              `with what is there it would be over ${LIMITS.instructions} characters; shorten your standing instructions and run again`,
            );
          else {
            const r = await api.call("PATCH", "/people/me/instructions", {
              instructions: merged,
            });
            r.status === 200
              ? done(item, "created")
              : done(item, "failed", `${r.status} ${problem(r.json)}`);
          }
        }
      } else if (item.kind === "memory") {
        if (have.memories.has(norm(String(item.body.content))))
          done(item, "exists");
        else {
          const r = await api.call("POST", "/people/me/memories", item.body);
          if (r.status === 201) {
            have.memories.add(norm(String(item.body.content)));
            done(item, "created");
          } else done(item, "failed", `${r.status} ${problem(r.json)}`);
        }
      } else if (item.kind === "bot") {
        if (have.bots.has(item.key)) done(item, "exists");
        else {
          const r = await api.call("POST", "/bots", item.body);
          if (r.status === 201 || r.status === 200) {
            have.bots.add(item.key);
            done(item, "created");
          } else done(item, "failed", `${r.status} ${problem(r.json)}`);
        }
      } else if (item.kind === "app") {
        if (have.apps.has(item.key)) done(item, "exists");
        else {
          const r = await api.call("POST", "/apps", item.body);
          if (r.status === 201 || r.status === 200) {
            have.apps.add(item.key);
            done(
              item,
              "created",
              "connect it on Apps if it asks for a sign-in or key",
            );
          } else done(item, "failed", `${r.status} ${problem(r.json)}`);
        }
      } else if (item.kind === "document") {
        const r = await api.call("POST", "/artifacts", item.body);
        r.status === 201 || r.status === 200
          ? done(item, "created")
          : done(item, "failed", `${r.status} ${problem(r.json)}`);
      }
    } catch (e) {
      done(item, "failed", (e as Error).message);
    }
  }
  return results;
}

// ---------- the command ----------

export function summarize(plan: Plan, verbose = false): string {
  const by = new Map<string, PlanItem[]>();
  for (const i of plan.items) by.set(i.kind, [...(by.get(i.kind) ?? []), i]);
  const names: Record<Kind, string> = {
    skill: "Skills",
    instructions: "Standing instructions",
    memory: "Memories",
    bot: "Bots",
    app: "Apps (by address)",
    document: "Documents",
  };
  const SHOW = 8;
  let out = "";
  for (const [k, items] of by) {
    const files = new Set(items.map((i) => i.source)).size;
    out += `\n${names[k as Kind]} (${items.length}${k === "memory" ? ` from ${files} files` : ""})\n`;
    const shown = verbose ? items : items.slice(0, SHOW);
    for (const i of shown)
      out += `  ${i.kind === "memory" ? clip(i.key.replace(/\s+/g, " "), 70) : i.key}  ← ${i.source}\n`;
    if (shown.length < items.length)
      out += `  … and ${items.length - shown.length} more (--verbose to list all)\n`;
  }
  if (plan.skipped.length) {
    const reasons = new Map<string, number>();
    for (const s of plan.skipped) {
      const r = s.why
        .replace(/ (of|from) (~\/|\/).*/, "")
        .replace(/ ?\(.*?\)/, "")
        .trim();
      const key = `${s.what.replace(/ .*/, "")}: ${r}`;
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
    }
    out += `\nNot imported (${plan.skipped.length})\n`;
    if (verbose)
      for (const s of plan.skipped)
        out += `  ${s.what} (${s.source}): ${s.why}\n`;
    else {
      for (const [r, n] of reasons) out += `  ${n} × ${r}\n`;
      out += "  (--verbose for each one)\n";
    }
  }
  return out || "\nNothing found to import.\n";
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(args: string[]) {
  const expand = (p?: string) => (p ? p.replace(/^~(?=$|\/)/, homedir()) : p);
  const home = expand(arg(args, "--home")) ?? homedir();
  let plan: Plan = arg(args, "--plan-in")
    ? JSON.parse(readFileSync(expand(arg(args, "--plan-in")) as string, "utf8"))
    : scan({
        home,
        codeRoot: expand(arg(args, "--code-root")),
        claudeAiExport: expand(arg(args, "--claude-ai-export")),
      });
  const only = arg(args, "--only")
    ?.split(",")
    .map((s) => s.trim().replace(/s$/, ""));
  if (only)
    plan = { ...plan, items: plan.items.filter((i) => only.includes(i.kind)) };
  console.log(summarize(plan, args.includes("--verbose")));
  const out = arg(args, "--plan");
  if (out) {
    writeFileSync(out, JSON.stringify(plan, null, 2));
    console.log(
      `Plan written to ${out}. Edit it, then run with --plan-in ${out} --apply.`,
    );
  }
  if (!args.includes("--apply")) {
    console.log("Nothing was changed. Run again with --apply to import.");
    return;
  }
  const base = process.env.OPENBOT_URL;
  const key = process.env.OPENBOT_API_KEY;
  if (!base || !key) {
    console.error(
      "Set OPENBOT_URL and OPENBOT_API_KEY (Settings → API keys) to import.",
    );
    process.exit(2);
  }
  const results = await apply(
    new Api(base, key, arg(args, "--org") ?? "default"),
    plan,
    { overwrite: args.includes("--overwrite"), log: console.log },
  );
  const count = (o: Result["outcome"]) =>
    results.filter((r) => r.outcome === o).length;
  console.log(
    `\n${count("created")} imported, ${count("exists")} already there, ${count("failed")} failed.`,
  );
  if (count("failed")) process.exit(1);
}

if (import.meta.main) await main(process.argv.slice(2));
