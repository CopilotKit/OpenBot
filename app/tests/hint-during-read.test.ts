import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { approvalKeys } from "@/lib/approvals";
import { applyHint } from "@/lib/live/apply-hints";

/**
 * A HINT THAT ARRIVES WHILE A READ IS UNDER WAY IS NOT LOST.
 *
 * Found in the parity runs on staging (PX-45): after Allow once on an email, the conversation kept
 * the step it had stopped on, with neither the next card nor the Bot's reply, until a reload. The
 * server said the carried-on turn was over (its `approvals` hint), but a read of the queue had begun
 * before that, and the hint was joined to it: its answer, from before the change, was kept as the
 * news. The real query client and the real hint handler; only the server is a variable.
 */
test("a read under way when a hint arrives is followed by one that sees the change", async () => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  /** The request's status as the server holds it now. */
  let server = "approved";
  let release: () => void = () => {};
  let reads = 0;
  const observer = new QueryObserver(client, {
    queryKey: approvalKeys.queue,
    queryFn: async () => {
      reads += 1;
      // What the server held when the read began, answered a moment later.
      const seen = server;
      if (reads === 2) await new Promise<void>((done) => (release = done));
      return seen;
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  await new Promise((done) => setTimeout(done, 0));
  expect(observer.getCurrentResult().data).toBe("approved");

  // A read begins (another hint, a window focus): it will answer with what it saw, "approved".
  void client.invalidateQueries({ queryKey: approvalKeys.queue });
  await new Promise((done) => setTimeout(done, 0));
  expect(reads).toBe(2);

  // The server's turn ends, and it says so while that read is still under way.
  server = "completed";
  applyHint(client, { changed: ["approvals"] });
  release();

  await new Promise((done) => setTimeout(done, 20));
  expect(observer.getCurrentResult().data).toBe("completed");
  unsubscribe();
  client.clear();
});
