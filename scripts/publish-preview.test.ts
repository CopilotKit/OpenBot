import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "preview-publish-sequence-"));
  cleanups.push(dir);
  const git = (...args: string[]) => {
    const p = Bun.spawnSync(["git", ...args], { cwd: dir });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    return p.stdout.toString().trim();
  };
  git("init", "--initial-branch=main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  const candidates: Record<
    string,
    { tag: string; sha: string; path: string; feed: unknown }
  > = {};
  for (const [index, name] of ["C", "A", "B"].entries()) {
    writeFileSync(join(dir, "source.txt"), name);
    git("add", "source.txt");
    git("commit", "-m", name);
    const sha = git("rev-parse", "HEAD"),
      version = `1.2.4-internal.${index + 1}.1.g${sha.slice(0, 12)}`,
      tag = `v${version}`;
    git("tag", tag);
    const path = join(dir, name);
    mkdirSync(path);
    const archive = Buffer.from(`source-${sha}`),
      base = `https://github.com/CopilotKit/OpenBot/releases/download/${tag}`;
    const release = JSON.parse(
      readFileSync(
        join(
          root,
          "desktop/src-tauri/test-fixtures/release-manifest-v1.1.0.json",
        ),
        "utf8",
      ),
    );
    release.version = tag;
    release.source.commit = sha;
    release.source.upstreamCommit = sha;
    release.distribution.channel = "dev";
    release.artifacts.source = {
      url: `${base}/source.tar.gz`,
      sha256: createHash("sha256").update(archive).digest("hex"),
    };
    const candidate = {
      schemaVersion: 1,
      channel: "dev",
      version,
      sourceSha: sha,
      sequence: index + 1,
      repository: "CopilotKit/OpenBot",
    };
    const feed = {
      version,
      notes: `Build ${name}`,
      pub_date: "2026-11-30T08:00:00Z",
      platforms: Object.fromEntries(
        ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"].map(
          (platform) => [
            platform,
            {
              url: `${base}/${platform}.bin`,
              signature: Buffer.from("test-signature").toString("base64"),
            },
          ],
        ),
      ),
    };
    for (const [file, value] of Object.entries({
      "preview-candidate.json": candidate,
      "release-manifest.json": release,
      "container-images.json": {
        version: tag,
        commit: sha,
        images: release.artifacts.images,
      },
      "latest.json": feed,
    }))
      writeFileSync(join(path, file), JSON.stringify(value));
    writeFileSync(join(path, "source.tar.gz"), archive);
    for (const platform of Object.keys(feed.platforms))
      writeFileSync(join(path, `${platform}.bin`), "test archive");
    candidates[name] = { tag, sha, path, feed };
  }
  git("update-ref", "refs/remotes/origin/main", candidates.B!.sha);
  const statePath = join(dir, "remote.json"),
    remote = join(dir, "remote");
  mkdirSync(remote);
  mkdirSync(join(dir, "bin"));
  writeFileSync(
    statePath,
    JSON.stringify({
      exists: false,
      failLatest: 0,
      tags: Object.values(candidates).map((c) => c.tag),
    }),
  );
  const gh = join(dir, "bin/gh");
  writeFileSync(
    gh,
    `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');const a=process.argv.slice(2),statePath=process.env.PREVIEW_FAKE_STATE,dir=process.env.PREVIEW_FAKE_REMOTE;const state=JSON.parse(fs.readFileSync(statePath,'utf8'));fs.appendFileSync(process.env.PREVIEW_FAKE_LOG,JSON.stringify(a)+'\\n');const save=()=>fs.writeFileSync(statePath,JSON.stringify(state));const value=k=>a[a.indexOf(k)+1];const fail=m=>{console.error(m);process.exit(1)};
if(a[0]==='release'&&a[1]==='view'){const tag=a[2];if(tag==='updates-dev'){if(!state.exists)fail('release not found (HTTP 404)');console.log(JSON.stringify({tagName:tag,isPrerelease:true,isDraft:false,assets:fs.readdirSync(dir).map(name=>({name}))}));}else{if(!state.tags.includes(tag))fail('release not found');console.log(JSON.stringify({tagName:tag,isPrerelease:true,isDraft:false}));}process.exit(0)}
if(a[0]==='release'&&a[1]==='create'){state.exists=true;save();process.exit(0)}
if(a[0]==='release'&&a[1]==='download'){const name=value('--pattern'),dest=value('--dir');if(!fs.existsSync(path.join(dir,name)))fail('asset missing');fs.copyFileSync(path.join(dir,name),path.join(dest,name));process.exit(0)}
if(a[0]==='release'&&a[1]==='upload'){const source=a[3],name=path.basename(source),dest=path.join(dir,name);if(fs.existsSync(dest)){if(!a.includes('--clobber'))fail('asset already exists');fs.unlinkSync(dest)}if(name==='latest.json'&&state.failLatest>0){state.failLatest--;save();fail('simulated network failure after asset deletion')}fs.copyFileSync(source,dest);process.exit(0)}
fail('unexpected fake-gh command '+a.join(' '));
`,
  );
  chmodSync(gh, 0o755);
  const minisign = join(dir, "bin/minisign");
  writeFileSync(minisign, "#!/bin/sh\nexit 0\n");
  chmodSync(minisign, 0o755);
  const log = join(dir, "commands.log");
  writeFileSync(log, "");
  const publish = (name: string) => {
    const c = candidates[name]!;
    const p = Bun.spawnSync(
      [
        process.execPath,
        join(root, "scripts/publish-preview.ts"),
        "--channel",
        "dev",
        "--tag",
        c.tag,
        "--directory",
        c.path,
        "--repository",
        "CopilotKit/OpenBot",
      ],
      {
        cwd: dir,
        env: {
          ...process.env,
          PATH: `${join(dir, "bin")}:${process.env.PATH}`,
          PREVIEW_FAKE_STATE: statePath,
          PREVIEW_FAKE_REMOTE: remote,
          PREVIEW_FAKE_LOG: log,
        },
      },
    );
    return {
      code: p.exitCode,
      text: p.stdout.toString() + p.stderr.toString(),
    };
  };
  const failUploads = (count: number) => {
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    state.failLatest = count;
    writeFileSync(statePath, JSON.stringify(state));
  };
  return { dir, remote, log, publish, failUploads, candidates };
}

test("failed B replacement restores A and rejects an older C on the next invocation", () => {
  const f = fixture();
  expect(f.publish("A").code).toBe(0);
  const previous = readFileSync(join(f.remote, "latest.json"), "utf8");
  f.failUploads(1);
  expect(f.publish("B").code).not.toBe(0);
  expect(readFileSync(join(f.remote, "latest.json"), "utf8")).toBe(previous);
  const stale = f.publish("C");
  expect(stale.code).not.toBe(0);
  expect(stale.text).toMatch(/older|backwards/);
  expect(readFileSync(join(f.remote, "latest.json"), "utf8")).toBe(previous);
});

test("lost latest asset fails closed and preserves immutable publication checkpoints for recovery", () => {
  const f = fixture();
  expect(f.publish("A").code).toBe(0);
  f.failUploads(2);
  const failed = f.publish("B");
  expect(failed.code).not.toBe(0);
  expect(existsSync(join(f.remote, "latest.json"))).toBe(false);
  const before = readFileSync(f.log, "utf8").split("\n").filter(Boolean).length;
  const stale = f.publish("C");
  expect(stale.code).not.toBe(0);
  expect(stale.text).toMatch(/recovery|restore/i);
  const calls = readFileSync(f.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .slice(before)
    .map((line) => JSON.parse(line));
  expect(
    calls.some((a: string[]) => a[1] === "upload" || a[1] === "create"),
  ).toBe(false);
  expect(
    existsSync(join(f.remote, `publication-${f.candidates.A!.tag}.json`)),
  ).toBe(true);
  expect(
    existsSync(join(f.remote, `publication-${f.candidates.B!.tag}.json`)),
  ).toBe(true);
});

test("failed first publication cannot turn an empty existing pointer into a new bootstrap", () => {
  const f = fixture();
  f.failUploads(1);
  expect(f.publish("A").code).not.toBe(0);
  const retry = f.publish("C");
  expect(retry.code).not.toBe(0);
  expect(retry.text).toMatch(/recovery|restore/i);
});

test("a restored A cannot erase the higher attempted B identity", () => {
  const f = fixture();
  expect(f.publish("A").code).toBe(0);
  f.failUploads(1);
  expect(f.publish("B").code).not.toBe(0);
  const rewind = f.publish("A");
  expect(rewind.code).not.toBe(0);
  expect(rewind.text).toMatch(/older|backwards/);
  expect(f.publish("B").code).toBe(0);
  expect(
    JSON.parse(readFileSync(join(f.remote, "latest.json"), "utf8")).version,
  ).toBe((f.candidates.B!.feed as { version: string }).version);
});

test("corrupt existing latest cannot be treated as a fresh channel", () => {
  const f = fixture();
  expect(f.publish("A").code).toBe(0);
  writeFileSync(join(f.remote, "latest.json"), "{not-json");
  const before = readFileSync(f.log, "utf8").split("\n").filter(Boolean).length;
  const result = f.publish("B");
  expect(result.code).not.toBe(0);
  expect(result.text).toMatch(/corrupt|restore/i);
  const calls = readFileSync(f.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .slice(before)
    .map((line) => JSON.parse(line));
  expect(
    calls.some((a: string[]) => a[1] === "upload" || a[1] === "create"),
  ).toBe(false);
});
