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
 */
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
