/**
 * Listen port for a Bot process.
 *
 * An empty `PORT=` (compose blank, leftover `.env` line) is unset, not zero — the same empty-string
 * trap #96/#114/#312/#343 found for the server, computer, and supervisor. `??` only fires on
 * undefined, so `Number.parseInt("", 10)` used to be `NaN` and `Bun.serve({ port: NaN })` bound an
 * ephemeral port while compose still published 4200/4201. Prefix typos (`42o0`) also used to start
 * on 42 via parseInt.
 *
 * `anyPort`: a process that prints the port it holds once it listens may also be given `PORT=0`,
 * the system's "any free port", as a test starting it does: a port chosen before a process starts is
 * free only until somebody else takes it, so the test binds 0 and reads the port back (Node's
 * `listen(0)`, Go's httptest). Off by default: most callers publish or dial the port they read.
 */
export function listenPort(
  raw: string | undefined,
  fallback: number,
  options: { anyPort?: boolean } = {},
): { ok: true; port: number } | { ok: false; reason: string } {
  const trimmed = raw?.trim();
  if (!trimmed) return { ok: true, port: fallback };
  const lowest = options.anyPort ? 0 : 1;
  const reason = `PORT must be a whole number from ${lowest} to 65535 (got ${JSON.stringify(raw)}).`;
  if (!/^\d+$/.test(trimmed)) return { ok: false, reason };
  const value = Number.parseInt(trimmed, 10);
  if (value < lowest || value > 65535) return { ok: false, reason };
  return { ok: true, port: value };
}
