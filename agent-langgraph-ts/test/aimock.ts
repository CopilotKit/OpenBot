/**
 * A model provider's own answers, recorded from it once and replayed here by aimock
 * (`@copilotkit/aimock`, CopilotKit's mock LLM server), on 127.0.0.1. No test calls a real provider.
 *
 * Strict: a request the recording never saw is answered 503 `no_fixture_match` instead of anything
 * else, so a test whose requests drifted from the recording fails rather than passing on a guess.
 *
 * `bun scripts/record-model-fixtures.ts` (at the repository root) records a fixture again, by hand,
 * outside CI: it runs the same test with `OPENBOT_AIMOCK_RECORDING` naming its recording aimock,
 * which this then hands out instead of a replay.
 */
import { fileURLToPath } from "node:url";
import { LLMock } from "@copilotkit/aimock";

export type Upstream = {
  /** aimock's address: the provider's root, as `ANTHROPIC_BASE_URL` takes it. */
  url: string;
  /** The replaying aimock, for its journal; undefined while recording. */
  mock?: LLMock;
  close: () => Promise<void>;
};

/** aimock replaying `test/fixtures/aimock/<name>.json`, or the recorder when one is running. */
export async function recorded(name: string): Promise<Upstream> {
  const recording = process.env.OPENBOT_AIMOCK_RECORDING?.trim();
  if (recording) return { url: recording, close: async () => {} };
  const mock = new LLMock({ port: 0, strict: true, logLevel: "silent" });
  mock.loadFixtureFile(
    fileURLToPath(new URL(`./fixtures/aimock/${name}.json`, import.meta.url)),
  );
  await mock.start();
  return { url: mock.url, mock, close: () => mock.stop() };
}
