/**
 * Loaded into the engine's own process (`--import`) by test/run-size.test.ts: memory the engine holds
 * outside any run, `HELD_HEAP_MIB` of it, live for as long as the process. What an earlier run left
 * behind, or a cache, as the engine that ran out of memory on OpenBot Cloud on 17 Dec 2026 held it.
 */
const mib = Number(process.env.HELD_HEAP_MIB ?? "0");
const held: number[][] = [];
for (let at = 0; at < mib; at += 1)
  // 131072 doubles, one MiB each, every array its own.
  held.push(Array.from({ length: 131_072 }, (_, index) => index + at + 0.5));
(globalThis as { heldHeap?: number[][] }).heldHeap = held;
