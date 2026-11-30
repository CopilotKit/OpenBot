import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { file } from "bun";
import {
  EMOJIBASE_URL,
  EMOJIBASE_VERSION,
  emojibaseHeaders,
} from "@/lib/emoji-data";
import { servedHeaders } from "../serve";
import { answerEmojiData } from "../vite.config";

/*
 * The emoji picker's data is served with an ETag and kept for a year, by the installed app's server
 * (serve.ts) and by the dev server (vite.config.ts). frimousse keeps the data in localStorage with
 * its ETag, and in each new session sends a HEAD and compares: with no ETag, every new session
 * downloaded the whole set again.
 */

const DATA_PATH = `${EMOJIBASE_URL}/en/data.json`;
const KEPT = {
  "content-type": "application/json; charset=utf-8",
  etag: `"emojibase-${EMOJIBASE_VERSION}-en/data.json"`,
  "cache-control": "public, max-age=31536000, immutable",
};

describe("the headers emojibase's files are served with", () => {
  test("name the version and the file, and keep it for a year", () => {
    expect(emojibaseHeaders(`${EMOJIBASE_VERSION}/en/data.json`)).toEqual(KEPT);
    expect(
      emojibaseHeaders(`${EMOJIBASE_VERSION}/en/messages.json`)?.etag,
    ).toBe(`"emojibase-${EMOJIBASE_VERSION}-en/messages.json"`);
  });

  test("a new version is a new ETag", () => {
    expect(emojibaseHeaders("19.0.0/en/data.json")?.etag).not.toBe(KEPT.etag);
  });

  test("a path with no version or no file, or one that could break the header, has none", () => {
    expect(emojibaseHeaders("")).toBeNull();
    expect(emojibaseHeaders("data.json")).toBeNull();
    expect(emojibaseHeaders(`${EMOJIBASE_VERSION}/`)).toBeNull();
    expect(emojibaseHeaders('18.0.0/en/"data.json')).toBeNull();
  });
});

describe("the installed app's server", () => {
  test("sends them for emojibase's files", () => {
    expect(new Headers(servedHeaders(DATA_PATH))).toEqual(new Headers(KEPT));
  });

  test("sends nothing extra for the folder alone, or for other files", () => {
    expect(servedHeaders("/emojibase/")).toBeUndefined();
    expect(servedHeaders("/assets/index-abc.js")).toBeUndefined();
  });

  test("answers a HEAD with the ETag and no body", async () => {
    const directory = await mkdtemp(join(tmpdir(), "openbot-emojibase-"));
    const data = join(directory, "data.json");
    await writeFile(data, '[{"emoji":"😀"}]');
    // As serve.ts answers a file it found: the file, with `servedHeaders`.
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        new Response(file(data), {
          headers: servedHeaders(new URL(request.url).pathname),
        }),
    });
    try {
      const address = `http://127.0.0.1:${server.port}${DATA_PATH}`;
      const head = await fetch(address, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("etag")).toBe(KEPT.etag);
      expect(await head.text()).toBe("");
      const get = await fetch(address);
      expect(get.headers.get("etag")).toBe(KEPT.etag);
      expect(await get.json()).toEqual([{ emoji: "😀" }]);
    } finally {
      server.stop(true);
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("the dev server", () => {
  async function ask(method: string, url: string, base = "/") {
    const directory = await mkdtemp(join(tmpdir(), "openbot-emojibase-"));
    await Bun.write(join(directory, "en/data.json"), '[{"emoji":"😀"}]');
    const headers = new Map<string, string>();
    let body: unknown;
    let ended = false;
    let passed = false;
    const response = {
      setHeader: (name: string, value: string) => {
        headers.set(name, value);
      },
      end: (chunk?: unknown) => {
        ended = true;
        body = chunk;
      },
    } as unknown as ServerResponse;
    answerEmojiData(
      base,
      directory,
      { method, url } as IncomingMessage,
      response,
      () => {
        passed = true;
      },
    );
    await rm(directory, { recursive: true, force: true });
    return { headers, body, ended, passed };
  }

  test("answers a GET with the file and the headers", async () => {
    const got = await ask("GET", DATA_PATH);
    expect(got.passed).toBe(false);
    expect(Object.fromEntries(got.headers)).toEqual(KEPT);
    expect(String(got.body)).toBe('[{"emoji":"😀"}]');
  });

  test("answers a HEAD with the headers and no body", async () => {
    const got = await ask("HEAD", `${DATA_PATH}?v=1`);
    expect(got.ended).toBe(true);
    expect(got.body).toBeUndefined();
    expect(got.headers.get("etag")).toBe(KEPT.etag);
  });

  test("answers under the path the app is served at", async () => {
    const got = await ask("GET", `/__app${DATA_PATH}`, "/__app/");
    expect(got.headers.get("etag")).toBe(KEPT.etag);
  });

  test("passes on any other method, and any other path", async () => {
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const got = await ask(method, DATA_PATH);
      expect(got.passed).toBe(true);
      expect(got.ended).toBe(false);
    }
    expect((await ask("GET", `${EMOJIBASE_URL}/en/other.json`)).passed).toBe(
      true,
    );
  });
});
