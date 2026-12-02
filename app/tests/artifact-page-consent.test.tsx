import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  ArtifactCommentCard,
  ArtifactCommentsReadCard,
} from "@/components/artifacts/comments/comment-tool-cards";
import { usePageConsent } from "@/components/artifacts/page-consent/page-consent-dialog";
import { PagePermissions } from "@/components/artifacts/page-consent/page-permissions";
import type {
  ConsentAnswer,
  ConsentInfo,
} from "@/lib/artifacts/bridge/capabilities/page-capabilities";
import { toolOutcome } from "@/lib/copilot/artifact-comment-tools";
import { queryClient } from "@/query-client";
import {
  type FakeArtifactServer,
  fakeArtifactServer,
} from "./artifact-pages-api";
import { settleReactWork } from "./settle-react-work";

/*
 * What a person sees of a page artifact's capabilities (the question a page's first ask puts to
 * them, and Page permissions, where they change their mind) and the cards a Bot's comment tools
 * draw in a conversation. The server is the stand-in at the spec's addresses.
 */

beforeAll(() =>
  GlobalRegistrator.register({ url: "http://openbot.test/" } as never),
);
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const realFetch = global.fetch;
let server: FakeArtifactServer;
beforeEach(() => {
  queryClient.clear();
  server = fakeArtifactServer();
  global.fetch = server.fetch as typeof fetch;
});
afterEach(() => {
  global.fetch = realFetch;
});

function Asker({
  info,
  onAnswer,
}: {
  info: ConsentInfo;
  onAnswer: (answer: ConsentAnswer) => void;
}) {
  const { askConsent, dialog } = usePageConsent();
  const [asked, setAsked] = useState(false);
  return (
    <>
      <button
        onClick={() => {
          setAsked(true);
          void askConsent(info).then(onAnswer);
        }}
        type="button"
      >
        {asked ? "Asked" : "Ask"}
      </button>
      {dialog}
    </>
  );
}

function draw(node: React.ReactNode) {
  const view = render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
  return { view, person: userEvent.setup({ document }) };
}

test("the question says what the page gets, and Allow and Don't allow answer it", async () => {
  const answers: ConsentAnswer[] = [];
  const { view, person } = draw(
    <Asker
      info={{ capability: "storage", defaultBotId: null }}
      onAnswer={(answer) => answers.push(answer)}
    />,
  );
  await person.click(view.getByRole("button", { name: "Ask" }));
  expect(
    await view.findByRole("dialog", { name: "Let this page save data?" }),
  ).toBeTruthy();
  expect(view.getByText(/It can't see anything else you have/)).toBeTruthy();
  await person.click(view.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(answers).toEqual([{ allow: true }]));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("for apps it asks which Bot's apps, the artifact's Bot first", async () => {
  const answers: ConsentAnswer[] = [];
  const { view, person } = draw(
    <Asker
      info={{ capability: "apps", defaultBotId: "atlas" }}
      onAnswer={(answer) => answers.push(answer)}
    />,
  );
  await person.click(view.getByRole("button", { name: "Ask" }));
  await view.findByRole("dialog", { name: "Let this page use your apps?" });
  await waitFor(() =>
    expect(
      view.getByRole("combobox", { name: "Use the apps of" }).textContent,
    ).toContain("Atlas"),
  );
  await person.click(view.getByRole("button", { name: "Allow" }));
  await waitFor(() =>
    expect(answers).toEqual([{ allow: true, botId: "atlas" }]),
  );
});

test("closing the question without answering is a no", async () => {
  const answers: ConsentAnswer[] = [];
  const { view, person } = draw(
    <Asker
      info={{ capability: "model", defaultBotId: null }}
      onAnswer={(answer) => answers.push(answer)}
    />,
  );
  await person.click(view.getByRole("button", { name: "Ask" }));
  await view.findByRole("dialog", { name: "Let this page ask the model?" });
  await person.keyboard("{Escape}");
  await waitFor(() => expect(answers).toEqual([{ allow: false }]));
});

test("Page permissions says each answer, and Ask again forgets one", async () => {
  server.decisions.storage = "allow";
  server.decisions.apps = "allow";
  server.botIds.apps = "atlas";
  server.decisions.model = "deny";
  server.available.user = false;
  const { view, person } = draw(<PagePermissions artifactId="art_1" />);
  expect(await view.findByText("Allowed.")).toBeTruthy();
  expect(view.getByText("Allowed, with Atlas's apps.")).toBeTruthy();
  expect(view.getByText("Not allowed.")).toBeTruthy();
  expect(view.getByText("Not available here.")).toBeTruthy();
  const again = view.getAllByRole("button", { name: "Ask again" });
  expect(again).toHaveLength(3);
  // In the protocol's order: save data, ask the model, use your apps.
  await person.click(again[1] as HTMLElement);
  await waitFor(() => expect(server.decisions.model).toBeNull());
  await waitFor(() => expect(view.getByText("Not asked yet.")).toBeTruthy());
});

test("a Bot's reply draws as a card with the thread's words, who it answered for, and where the thread stands", () => {
  const outcome = toolOutcome<{ ok: boolean }>(
    JSON.stringify({
      ok: true,
      artifactId: "art_1",
      artifactTitle: "Q3 revenue review",
      threadId: "thread_1",
      status: "resolved",
      quote: "Can we say this in one sentence?",
      reply: "Done. It now reads one sentence.",
      botName: "Atlas",
      forPersonName: "Ana Ruiz",
    }),
  );
  expect(outcome?.ok).toBe(true);
  const { view } = draw(<ArtifactCommentCard outcome={outcome as never} />);
  const card = view.getByRole("figure", { name: "Replied to a comment" });
  expect(card.textContent).toContain("Q3 revenue review");
  expect(card.textContent).toContain("Can we say this in one sentence?");
  expect(card.textContent).toContain("Atlas for Ana Ruiz");
  expect(card.textContent).toContain("Done. It now reads one sentence.");
  expect(card.textContent).toContain("Resolved");
});

test("a read draws how many threads and the first few, and a refusal in words is still read", () => {
  const { view } = draw(
    <ArtifactCommentsReadCard
      outcome={{
        ok: true,
        artifactId: "art_1",
        artifactTitle: "Q3 revenue review",
        threads: [1, 2, 3, 4].map((n) => ({
          id: `t${n}`,
          status: n === 2 ? "resolved" : "open",
          version: 3,
          quote: n === 1 ? "the north" : null,
          sentToYou: n === 1,
          comments: [{ author: "Ana Ruiz", body: `Comment ${n}`, at: "" }],
        })),
      }}
    />,
  );
  const card = view.getByRole("figure", { name: "Read 4 comment threads" });
  expect(card.textContent).toContain("Ana Ruiz: Comment 1");
  expect(card.textContent).toContain("Sent to this Bot");
  expect(card.textContent).not.toContain("Comment 4");
  expect(card.textContent).toContain("And 1 more.");
  // As the server writes a refused call: its marker, then the outcome's JSON.
  expect(
    toolOutcome(
      'Refused. {"ok":false,"reason":"Only a thread sent to this Bot takes its reply."}',
    ),
  ).toEqual({
    ok: false,
    reason: "Only a thread sent to this Bot takes its reply.",
  } as never);
  expect(toolOutcome("Only threads sent to you accept a reply.")).toEqual({
    ok: false,
    reason: "Only threads sent to you accept a reply.",
  } as never);
});
