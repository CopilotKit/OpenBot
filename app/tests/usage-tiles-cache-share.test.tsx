import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { UsageTiles, type UsageTotals } from "@/components/usage/usage-report";
import { exact, share } from "@/lib/token-usage/view";
import { settleReactWork } from "./settle-react-work";

/**
 * THE USAGE TILES COUNT ONLY CACHE READS AS HITS.
 *
 * A call's input comes back from the provider as three separate counts: uncached, read from the
 * cache, and written to it. Anthropic's total input is all three ("total_input_tokens =
 * cache_read_input_tokens + cache_creation_input_tokens + input_tokens") and OpenAI's hit rate is
 * cached tokens over all input, where "cached_tokens counts billed reads and excludes tokens
 * charged as writes". A write is a miss that costs more than an uncached token. The Input tile
 * counted writes as hits, so a Claude route that wrote a fifth of its input read 100%. The same
 * tiles draw in the Bot's `get_usage` card.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function totals(counts: {
  uncached: number;
  read: number;
  written: number;
  output: number;
}): UsageTotals {
  return {
    requests: 120_000,
    unreportedRequests: 0,
    inputTokens: counts.uncached,
    cacheReadTokens: counts.read,
    cacheWriteTokens: counts.written,
    outputTokens: counts.output,
    reasoningTokens: 0,
    totalTokens: counts.uncached + counts.read + counts.written + counts.output,
  };
}

/** The tile whose number is the range's whole input, found by the exact count it carries. */
function inputTile(container: HTMLElement, input: number): HTMLElement {
  const tile = [
    ...container.querySelectorAll<HTMLElement>('[data-slot="usage-tile"]'),
  ].find((each) => each.querySelector(`[title="${exact(input)}"]`) !== null);
  if (!tile) throw new Error("No tile carries the range's input.");
  return tile;
}

test("a day of Claude calls shows the share read from the cache, not reads and writes together", () => {
  // Cloud's Anthropic route over one day of December 2026: most input read, a fifth written.
  const counts = {
    uncached: 110_000,
    read: 1_873_000_000,
    written: 415_000_000,
    output: 9_000_000,
  };
  const input = counts.uncached + counts.read + counts.written;
  const { container } = render(
    <UsageTiles people={40} scope="organization" totals={totals(counts)} />,
  );
  const tile = inputTile(container, input).textContent ?? "";

  expect(counts.read / input).toBeCloseTo(0.82, 2);
  expect(tile).toContain(share(counts.read, input));
  expect(tile).toContain(share(counts.written, input));
  expect(tile).not.toContain(share(counts.read + counts.written, input));
});

test("a route that reports no writes shows its read share alone", () => {
  // OpenAI-shaped: reads only, so there is no written share to show.
  const counts = {
    uncached: 140_000_000,
    read: 860_000_000,
    written: 0,
    output: 12_000_000,
  };
  const input = counts.uncached + counts.read;
  const { container } = render(
    <UsageTiles people={3} scope="mine" totals={totals(counts)} />,
  );
  const tile = inputTile(container, input).textContent ?? "";

  expect(tile).toContain(share(counts.read, input));
  expect(tile).not.toMatch(/(^|[^\d.,])0\s?%/);
});
