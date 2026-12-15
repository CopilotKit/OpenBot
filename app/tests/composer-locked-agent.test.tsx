import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "@/components/channels/composer/composer";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import { settleReactWork } from "./settle-react-work";

/*
 * A message box locked to one Bot (`lockedAgent`), as home's box is when a Bot in the Bots panel
 * opened it: the Bot's `@` chip starts the words, inside them so a long message wraps under it as it
 * would under a chip typed with `@`. Every message goes to that Bot, and the chip is no part of the
 * message: the words alone are sent, and a box holding only the chip has nothing to send.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const GENERAL = {
  id: "general",
  name: "General Assistant",
  avatarSeed: "General Assistant",
};
const KNOWLEDGE = { id: "knowledge", name: "Knowledge", avatarSeed: "K" };

test("the Bot's chip starts the words, inside the editor", () => {
  const { container } = render(
    <Composer agents={[GENERAL]} lockedAgent={GENERAL} />,
  );
  const box = container.querySelector(
    '[data-slot="composer-input"] [role="textbox"]',
  );
  expect(box?.textContent?.startsWith("@General Assistant")).toBe(true);
});

test("a box holding only the Bot's chip has nothing to send", () => {
  const { getByLabelText } = render(
    <Composer agents={[GENERAL]} lockedAgent={GENERAL} />,
  );
  expect((getByLabelText("Send message") as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("the words go to the locked Bot, without its chip in them", async () => {
  const sent: ComposerDraft[] = [];
  const { getByLabelText } = render(
    <Composer
      agents={[GENERAL]}
      initialValue="hello again"
      lockedAgent={GENERAL}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
    />,
  );
  await userEvent
    .setup({ document })
    .click(getByLabelText("Send message") as HTMLButtonElement);
  await waitFor(() => expect(sent.length).toBe(1));
  expect(sent[0]?.text).toBe("hello again");
  expect(sent[0]?.agentId).toBe("general");
});

test("an `@` for another Bot in the words still sends to the locked one", async () => {
  const sent: ComposerDraft[] = [];
  const { getByLabelText } = render(
    <Composer
      agents={[GENERAL, KNOWLEDGE]}
      initialValue="ask @Knowledge too"
      lockedAgent={GENERAL}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
    />,
  );
  await userEvent
    .setup({ document })
    .click(getByLabelText("Send message") as HTMLButtonElement);
  await waitFor(() => expect(sent.length).toBe(1));
  expect(sent[0]?.agentId).toBe("general");
});
