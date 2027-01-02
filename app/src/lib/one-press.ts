import { useMemo, useRef } from "react";
import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";

/**
 * ONE PRESS AT A TIME, AND ONE KEY FOR PRESSES OF THE SAME THING.
 *
 * A control that writes is pressed again before the screen has redrawn (a double click, a key held
 * down, a slow network): `isPending` from useMutation is state, so it only disables the button on
 * the next render, and every press until then is sent. `press` is read where the press lands, so a
 * press while one is still going does nothing.
 *
 * And a press that does go, of the same thing as the one before (the same paste, the switch from
 * the same state), carries the same Idempotency-Key (`keyFor`): the server makes the write once and
 * answers each press with the first answer, so the screen shows what the first press did. Stripe's
 * and the IETF Idempotency-Key draft's rule: one key per intended operation, kept across retries.
 */
export function useOnePress() {
  const going = useRef(false);
  const kept = useRef<{ what: string; key: string } | null>(null);
  return useMemo(
    () => ({
      /**
       * The key for a press of `what`: the same while `what` is the same, a new one once it changes
       * (the text pasted, the state the press was made from). `what` is only compared here, never
       * sent: the key is random.
       */
      keyFor(what: string): string {
        if (kept.current?.what !== what)
          kept.current = { what, key: idempotencyKey() };
        return kept.current.key;
      },
      answered(error?: unknown): void {
        if (!error || (error instanceof ClientError && error.status < 500))
          kept.current = null;
      },
      /** Whether a press is still going. */
      get going() {
        return going.current;
      },
      /**
       * Runs `start` unless a press is still going. `start` calls `done` once its write has settled,
       * succeeded or not.
       */
      press(start: (done: () => void) => void): void {
        if (going.current) return;
        going.current = true;
        start(() => {
          going.current = false;
        });
      },
    }),
    [],
  );
}
