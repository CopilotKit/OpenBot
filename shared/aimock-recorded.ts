/**
 * A model provider's own answers, recorded from it once and replayed by aimock
 * (`@copilotkit/aimock`, CopilotKit's mock LLM server), on 127.0.0.1. No test calls a real provider.
 *
 * Strict: a request the recording never saw is answered 503 `no_fixture_match` instead of anything
 * else, so a test whose requests drifted from the recording fails rather than passing on a guess.
 *
 * `bun scripts/record-model-fixtures.ts` records a fixture again, by hand, outside CI: it runs the
 * same test with `OPENBOT_AIMOCK_RECORDING` naming its recording aimock, which this then hands out
 * instead of a replay. (agent-langgraph-ts/test/aimock.ts is the same for the Node engine's tests,
 * which install their own dependencies.)
 *
 * {@link withRequests} puts a recorder in front, for a test that holds a request to what the
 * provider's docs ask of it: it keeps each request exactly as it was sent and the output items each
 * answer handed back, which aimock's own journal normalizes away (its body is one shape for every
 * wire, which drops what only the Responses API carries). On the Responses API:
 * - {@link givesBackEveryItem}: every output item of every earlier answer given back, reasoning
 *   items unchanged (xAI: a changed reasoning item is a 400 "Could not decrypt the provided
 *   encrypted_content", a dropped one a 200 with worse results), which aimock itself does not check;
 * - {@link onlyAppends}: only appended to, never edited, so the provider reads it from cache up to
 *   its new items (xAI, Prompt caching: "a change to an earlier message breaks the cache from that
 *   message onward"). The share a provider really reads from cache is measured by hand against the
 *   provider, never in a test.
 */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { LLMock } from "@copilotkit/aimock";

export type Recorded = {
  /** aimock's address: the provider's root, as `ANTHROPIC_BASE_URL` takes it. */
  url: string;
  /** The replaying aimock, for its journal; undefined while recording. */
  mock?: LLMock;
  close: () => Promise<void>;
};

/** aimock replaying the fixture file at `path`, or the recorder when one is running. */
export async function recorded(path: string): Promise<Recorded> {
  const recording = process.env.OPENBOT_AIMOCK_RECORDING?.trim();
  if (recording) return { url: recording, close: async () => {} };
  const mock = new LLMock({ port: 0, strict: true, logLevel: "silent" });
  mock.loadFixtureFile(path);
  await mock.start();
  return { url: mock.url, mock, close: () => mock.stop() };
}

/** A fixture file under shared/fixtures/aimock, by name: `aimockFixture("xai-grok-tool-loop")`. */
export function aimockFixture(name: string): string {
  return fileURLToPath(
    new URL(`./fixtures/aimock/${name}.json`, import.meta.url),
  );
}

export type Item = Record<string, unknown>;

/** One request as it was sent, and what its answer handed back. */
export type SentRequest = {
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  status: number;
  /** The answer's output items, as the stream's `response.completed` (or the whole answer) held them. */
  output: Item[];
};

export type WithRequests = {
  /** The recorder's address: the provider's root, as {@link Recorded.url} is. */
  url: string;
  /** Every request, in the order sent. */
  requests: SentRequest[];
  close: () => Promise<void>;
};

/** Headers a hop carries for itself, which the recorder does not pass on. */
const HOP_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "accept-encoding",
]);

function read(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** The output items an answer handed back: its `response.completed` event's, or the whole answer's. */
function outputOf(text: string): Item[] {
  try {
    const whole = JSON.parse(text) as { output?: Item[] };
    if (Array.isArray(whole.output)) return whole.output;
  } catch {
    // A stream: read on.
  }
  for (const block of text.split("\n\n")) {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("");
    if (!data || data === "[DONE]") continue;
    try {
      const event = JSON.parse(data) as {
        type?: string;
        response?: { output?: Item[] };
      };
      if (
        (event.type === "response.completed" ||
          event.type === "response.incomplete") &&
        Array.isArray(event.response?.output)
      )
        return event.response.output;
    } catch {
      // Not an event of the Responses API.
    }
  }
  return [];
}

/** {@link recorded}, behind a recorder that keeps every request as it was sent. */
export async function withRequests(path: string): Promise<WithRequests> {
  const provider = await recorded(path);
  const upstream = provider.url.replace(/\/+$/, "");
  const requests: SentRequest[] = [];
  const server = createServer(async (request, response) => {
    const at = new URL(request.url ?? "/", "http://recorder");
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([name, value]) => [
        name,
        String(value),
      ]),
    );
    const text = await read(request);
    const forward = new Headers();
    for (const [name, value] of Object.entries(headers))
      if (!HOP_HEADERS.has(name)) forward.set(name, value);
    const answer = await fetch(`${upstream}${at.pathname}${at.search}`, {
      method: request.method ?? "POST",
      headers: forward,
      ...(text ? { body: text } : {}),
    });
    const answered = await answer.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Recorded as nothing: the test reads the status.
    }
    requests.push({
      path: at.pathname,
      headers,
      body,
      status: answer.status,
      output: outputOf(answered),
    });
    response.writeHead(answer.status, {
      "content-type": answer.headers.get("content-type") ?? "application/json",
    });
    response.end(answered);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await provider.close();
    },
  };
}

/** A request's input as items: a string is one user message. */
export function inputOf(sent: SentRequest): Item[] {
  const input = sent.body.input;
  if (typeof input === "string") return [{ role: "user", content: input }];
  return Array.isArray(input) ? (input as Item[]) : [];
}

/**
 * Whether every request after the first gave back every output item of the answer before it,
 * reasoning items byte for byte (their `encrypted_content` unchanged), in order. The names of
 * what is missing or changed, or none.
 */
export function givesBackEveryItem(requests: readonly SentRequest[]): string[] {
  const problems: string[] = [];
  for (let n = 1; n < requests.length; n++) {
    const before = requests[n - 1] as SentRequest;
    const sent = inputOf(requests[n] as SentRequest);
    for (const item of before.output) {
      if (item.type === "reasoning") {
        const back = sent.find(
          (given) =>
            given.type === "reasoning" &&
            given.encrypted_content === item.encrypted_content,
        );
        if (!back)
          problems.push(
            `request ${n + 1}: reasoning ${item.id} not given back unchanged`,
          );
      } else if (item.type === "function_call") {
        const back = sent.find(
          (given) =>
            given.type === "function_call" && given.call_id === item.call_id,
        );
        if (!back)
          problems.push(
            `request ${n + 1}: call ${item.call_id} not given back`,
          );
        else if (
          !sent.some(
            (given) =>
              given.type === "function_call_output" &&
              given.call_id === item.call_id,
          )
        )
          problems.push(`request ${n + 1}: call ${item.call_id} has no result`);
      }
    }
  }
  return problems;
}

/** An item as the model reads it: what it says, in whatever field order, ids and statuses aside. */
function said(item: unknown): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value as Item)
        .filter(
          ([name, field]) =>
            name !== "id" &&
            name !== "status" &&
            field !== null &&
            field !== undefined,
        )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, field]) => [name, canonical(field)]),
    );
  };
  return JSON.stringify(canonical(item));
}

/**
 * Whether each request's input begins with the request before it, word for word (instructions,
 * tools, then every item it sent): only appended to, so the provider reads it from cache up to the
 * new items. The first request that changed an earlier item, or none.
 */
export function onlyAppends(requests: readonly SentRequest[]): string[] {
  const problems: string[] = [];
  for (let n = 1; n < requests.length; n++) {
    const before = requests[n - 1] as SentRequest;
    const after = requests[n] as SentRequest;
    if (said(before.body.instructions) !== said(after.body.instructions))
      problems.push(`request ${n + 1}: instructions changed`);
    if (said(before.body.tools) !== said(after.body.tools))
      problems.push(`request ${n + 1}: tools changed`);
    const was = inputOf(before);
    const is = inputOf(after);
    for (let i = 0; i < was.length; i++)
      if (said(was[i]) !== said(is[i])) {
        problems.push(`request ${n + 1}: input item ${i + 1} changed`);
        break;
      }
  }
  return problems;
}
