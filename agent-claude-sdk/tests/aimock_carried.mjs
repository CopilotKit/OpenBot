// aimock, strict, answering from a fixture file, whose Anthropic answers report the input tokens
// each request carries, as the Messages API does.
//
// aimock serves a Messages answer's usage only as a fixture gives it (none at all when it gives
// none), while the API reports what every request came to. A fixture whose `usage` is "carried" is
// answered with that request's own count instead: its system prompt, messages and tools, four
// characters a token. Until aimock reports it itself.
//
// node aimock_carried.mjs <aimock's dist/index.js> <fixtures.json>; prints "listening on <url>".

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [, , aimockIndex, fixturesFile] = process.argv;
const { LLMock } = await import(pathToFileURL(aimockIndex).href);

/** What a request carries, in tokens at four characters each. */
const carried = (request) =>
  Math.ceil(
    JSON.stringify({
      messages: request.messages ?? [],
      tools: request.tools ?? [],
    }).length / 4,
  );

const fixtures = JSON.parse(readFileSync(fixturesFile, "utf8")).fixtures.map(
  (fixture) => {
    const usage = fixture.response?.usage;
    if (usage?.input_tokens !== "carried") return fixture;
    return {
      ...fixture,
      response: (request) => ({
        ...fixture.response,
        usage: { ...usage, input_tokens: carried(request) },
      }),
    };
  },
);

const mock = new LLMock({
  host: "127.0.0.1",
  port: 0,
  strict: true,
  // Every request journaled whole: a test reads what it sent, however large.
  journalBodyCapBytes: 0,
});
mock.addFixtures(fixtures);
const url = await mock.start();
console.log(`listening on ${url}`);

const stop = async () => {
  await mock.stop();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
