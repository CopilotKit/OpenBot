import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { SendFileCall } from "@/lib/copilot/send-file-tool";
import { settleReactWork } from "./settle-react-work";

/**
 * A code change reaches the conversation as a diff, and is drawn as one: live, after a reload, and
 * whoever sent it.
 *
 * Found in Sam's run (2026-12-09): a Bot working on a pull request wanted to show its change, read
 * that a .diff was not a file it could send, renamed it .diff.txt and sent it as a download. The person
 * saw a file name instead of the change. Now a ```diff in a Bot's words is drawn as a diff (a header
 * with the file and its counts, tinted added and removed rows), and so is a .diff, a .patch, or a text
 * file whose text is a diff, sent as a file. Keyed on the content alone, so a stock AG-UI agent's diff
 * is drawn exactly as a built-in Bot's: nothing here names an engine.
 */

const DIFF = [
  "diff --git a/src/greet.ts b/src/greet.ts",
  "index 3b18e51..a9c4f02 100644",
  "--- a/src/greet.ts",
  "+++ b/src/greet.ts",
  "@@ -1,4 +1,5 @@",
  " export function greet(name: string) {",
  '-  return "Hello " + name;',
  "+  const trimmed = name.trim();",
  '+  return "Hello, " + trimmed + "!";',
  " }",
  " ",
].join("\n");

const REPLY = `Here is the change:\n\n\`\`\`diff\n${DIFF}\n\`\`\`\n\nIt trims the name first.`;

const ATTACHMENTS: Record<string, string> = {
  "diff-file": DIFF,
  "renamed-diff": DIFF,
  "plain-notes": "Remember to:\n- buy milk\n- call Sam\n",
  revenue: "month,revenue\nOctober,120\n",
};
const read: string[] = [];
let realFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const path = String(input instanceof Request ? input.url : input);
    const id = /\/attachments\/([^/?#]+)/.exec(path)?.[1];
    if (id !== undefined) {
      const method = init?.method ?? "GET";
      if (method === "GET") read.push(id);
      const text = ATTACHMENTS[id];
      if (text === undefined)
        return Response.json({ code: "NOT_FOUND" }, { status: 404 });
      return method === "HEAD"
        ? new Response(null, { status: 200 })
        : new Response(text, { headers: { "content-type": "text/plain" } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  read.length = 0;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = realFetch;
  GlobalRegistrator.unregister();
});

function withQueries(ui: ReactElement) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {ui}
    </QueryClientProvider>,
  );
}

/** What a drawn diff carries: its name, and how many rows were added and removed. */
function drawn(region: HTMLElement) {
  return {
    added: region.querySelectorAll('[data-diff-row="add"]').length,
    removed: region.querySelectorAll('[data-diff-row="del"]').length,
    hunks: region.querySelectorAll('[data-diff-row="hunk"]').length,
  };
}

test("a ```diff in a Bot's reply is drawn as a diff while it streams, when it ends, and after a reload", async () => {
  const asked: Message = { id: "u1", role: "user", content: "Fix greet." };
  // Live: the reply cut off mid-hunk, as it arrives.
  const cut = REPLY.slice(0, REPLY.indexOf("+  return"));
  const live = withQueries(
    <ChatTranscript
      busy
      messages={[asked, { id: "a1", role: "assistant", content: cut }]}
      restoring={false}
    />,
  );
  const streaming = await live.findByRole("region", {
    name: "Diff of src/greet.ts",
  });
  expect(drawn(streaming)).toEqual({ added: 1, removed: 1, hunks: 1 });

  live.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <ChatTranscript
        busy={false}
        messages={[asked, { id: "a1", role: "assistant", content: REPLY }]}
        restoring={false}
      />
    </QueryClientProvider>,
  );
  const ended = await live.findByRole("region", {
    name: "Diff of src/greet.ts",
  });
  await waitFor(() =>
    expect(drawn(ended)).toEqual({ added: 2, removed: 1, hunks: 1 }),
  );
  const liveCounts = within(ended).getByText("+2").textContent;
  // Not drawn as highlighted code: the diff, in a code block's frame, is the only block.
  expect(live.container.querySelectorAll("pre")).toHaveLength(0);
  expect(
    live.container.querySelectorAll('[data-streamdown="code-block"]'),
  ).toHaveLength(1);
  live.unmount();

  // Reloaded: the transcript drawn again from the messages the server keeps.
  const reloaded = withQueries(
    <ChatTranscript
      messages={[asked, { id: "a1", role: "assistant", content: REPLY }]}
      restoring={false}
    />,
  );
  const again = await reloaded.findByRole("region", {
    name: "Diff of src/greet.ts",
  });
  expect(drawn(again)).toEqual({ added: 2, removed: 1, hunks: 1 });
  expect(within(again).getByText("+2").textContent).toBe(liveCounts);
  // Line numbers from the hunk header, and Copy and Download beside them.
  expect(within(again).getByRole("button", { name: "Copy diff" })).toBeTruthy();
  expect(
    within(again).getByRole("button", { name: "Download greet.ts.diff" }),
  ).toBeTruthy();
  const added = again.querySelectorAll('[data-diff-row="add"]');
  expect(added[1]?.textContent).toContain("3");
});

test("a path with a space in it is named whole, and is a rename only when it was renamed", async () => {
  // As `git diff` writes them: a path with a space is not quoted, and ends in a tab on its own line.
  const diff = [
    "diff --git a/docs/release notes.md b/docs/release notes.md",
    "index 1111111..2222222 100644",
    "--- a/docs/release notes.md\t",
    "+++ b/docs/release notes.md\t",
    "@@ -1 +1 @@",
    "-Draft",
    "+Final",
    "diff --git a/img/new logo.png b/img/new logo.png",
    "index 3333333..4444444 100644",
    "Binary files a/img/new logo.png and b/img/new logo.png differ",
    "diff --git a/old plan.md b/new plan.md",
    "similarity index 100%",
    "rename from old plan.md",
    "rename to new plan.md",
  ].join("\n");
  const { container, findByRole } = withQueries(
    <ChatTranscript
      messages={[
        { id: "u1", role: "user", content: "What changed?" },
        {
          id: "a1",
          role: "assistant",
          content: `\`\`\`diff\n${diff}\n\`\`\``,
        },
      ]}
      restoring={false}
    />,
  );
  await findByRole("region", { name: "Diff" });
  const files = [...container.querySelectorAll('[data-diff-row="file"]')];
  expect(
    files.map((file) => [
      file.querySelector("[title]")?.getAttribute("title"),
      /Renamed from [^+−]*/.exec(file.textContent ?? "")?.[0],
    ]),
  ).toEqual([
    ["docs/release notes.md", undefined],
    ["img/new logo.png", undefined],
    ["new plan.md", "Renamed from old plan.md"],
  ]);
});

test("an unlabelled fence shaped like a diff is a diff, and a list is not", async () => {
  const view = withQueries(
    <ChatTranscript
      messages={[
        { id: "u1", role: "user", content: "What changed?" },
        {
          id: "a1",
          role: "assistant",
          content: `\`\`\`\n${DIFF}\n\`\`\`\n\nAnd a list:\n\n- one\n- two`,
        },
      ]}
      restoring={false}
    />,
  );
  const region = await view.findByRole("region", {
    name: "Diff of src/greet.ts",
  });
  expect(drawn(region)).toEqual({ added: 2, removed: 1, hunks: 1 });
  expect(view.getAllByRole("region", { name: /^Diff/ })).toHaveLength(1);
});

const sent = (attachmentId: string, name: string, mimeType: string) =>
  JSON.stringify({
    ok: true,
    file: {
      attachmentId,
      name,
      mimeType,
      sizeBytes: 420,
      url: `/api/attachments/${attachmentId}`,
    },
  });

test("a .diff the Bot sent is drawn as the change in its card, with Copy and Download", async () => {
  const view = withQueries(
    <SendFileCall
      name="pr22-codex-website.diff"
      result={sent("diff-file", "pr22-codex-website.diff", "text/x-diff")}
    />,
  );
  const card = await view.findByRole("figure", {
    name: "File from the Bot: pr22-codex-website.diff",
  });
  await waitFor(() =>
    expect(drawn(card)).toEqual({ added: 2, removed: 1, hunks: 1 }),
  );
  expect(within(card).getByRole("button", { name: "Copy diff" })).toBeTruthy();
  expect(
    within(card).getByRole("button", {
      name: "Download pr22-codex-website.diff",
    }),
  ).toBeTruthy();
});

test("a text file whose text is a diff is drawn as one; a text file of prose is not", async () => {
  // The name Sam's Bot gave its diff, served as plain text.
  const renamed = withQueries(
    <SendFileCall
      name="pr22-codex-website.diff.txt"
      result={sent("renamed-diff", "pr22-codex-website.diff.txt", "text/plain")}
    />,
  );
  const card = await renamed.findByRole("figure", {
    name: "File from the Bot: pr22-codex-website.diff.txt",
  });
  await waitFor(() =>
    expect(drawn(card)).toEqual({ added: 2, removed: 1, hunks: 1 }),
  );
  cleanup();

  const notes = withQueries(
    <SendFileCall
      name="notes.txt"
      result={sent("plain-notes", "notes.txt", "text/plain")}
    />,
  );
  const plain = await notes.findByRole("figure", {
    name: "File from the Bot: notes.txt",
  });
  await waitFor(() => expect(read).toContain("plain-notes"));
  await settleReactWork();
  expect(plain.querySelectorAll("[data-diff-row]")).toHaveLength(0);
  expect(within(plain).queryByRole("button", { name: "Copy diff" })).toBeNull();
});

test("a CSV the Bot sent is never read to look for a diff", async () => {
  const view = withQueries(
    <SendFileCall
      name="revenue.csv"
      result={sent("revenue", "revenue.csv", "text/csv")}
    />,
  );
  await view.findByRole("figure", { name: "File from the Bot: revenue.csv" });
  await settleReactWork();
  expect(read).toEqual([]);
});
