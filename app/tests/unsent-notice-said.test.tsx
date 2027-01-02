import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { NOT_SENT } from "@openbot/shared/unsent-words";

GlobalRegistrator.register({ url: "http://localhost/" });

const { cleanup, fireEvent, render, screen } = await import(
  "@testing-library/react"
);
const { useUnsentNotice } = await import("@/components/channels/unsent-notice");
const { ClientError } = await import("@/lib/client");
const { failureOf } = await import("@/lib/load-failure");

/**
 * A SCREEN'S NOTICE FOR A SEND THAT FAILED SAYS IT BY THE RULE, NEVER IN THE ERROR'S OWN TEXT.
 *
 * FOUND ON STAGING: a send from Home that the server refused 500, with a problem
 * reading "Couldn't start the run.", said that with Try again, while the same refusal in a Bot's
 * chat and a group said "Your message wasn't sent. Try again.". Home's notice
 * (`useUnsentNotice`, which New conversation and New subthread use too) took the screen's words for
 * every failure but an unreached one and a refusal for good, and each screen builds those words from
 * the error itself (`failureOf`), so the server's own text came through.
 *
 * The notice is the real one, given what Home gives it (routes/_authed/_app/index.tsx).
 */

function Home({ failure }: { failure: unknown }) {
  const unsent = useUnsentNotice("unsent-notice-said");
  return (
    <>
      <button
        onClick={() =>
          unsent.say(
            failure,
            failureOf(failure, "Couldn't send your message. Try again."),
          )
        }
        type="button"
      >
        Send
      </button>
      {unsent.notice}
    </>
  );
}

const refused = (status: number, detail: string) =>
  new ClientError(detail, status, undefined, {
    type: "https://open.bot/errors/internal",
    title: "Internal error",
    status,
    detail,
  });

/** What the notice says, once Home has said `failure`. */
function said(failure: unknown): string {
  render(<Home failure={failure} />);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  return screen.getByRole("alert").textContent ?? "";
}

afterEach(() => cleanup());
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("a send from Home the server refused 500 says the message wasn't sent, with Try again", () => {
  for (const status of [500, 502, 504]) {
    const words = said(refused(status, "Couldn't start the run."));
    expect([status, words.includes("Couldn't start the run.")]).toEqual([
      status,
      false,
    ]);
    // The one sentence every screen says for it, a Bot's main chat's too (shared/unsent-words.ts).
    expect(words).toContain(NOT_SENT);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    cleanup();
  }
});

test("a refusal for now says the server's own sentence", () => {
  expect(said(refused(503, "Messages can't be sent right now."))).toContain(
    "Messages can't be sent right now.",
  );
});
