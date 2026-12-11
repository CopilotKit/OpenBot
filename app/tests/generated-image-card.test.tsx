import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { GENERATE_IMAGE_TOOL } from "@openbot/shared/generate-image";
import { formatDate, formatTime } from "@openbot/shared/time-text";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { resetsWhen } from "@/components/channels/generated-image-card";
import { attachmentAddress } from "@/lib/channels/attachments";
import { GenerateImageTool } from "@/lib/copilot/generate-image-tool";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A picture a Bot made, as the conversation draws it: while it is being made, once it is made, and
 * when it wasn't, live and after a reload.
 *
 * Every conversation here is read the way a reopened one is: turns in the history store's own
 * dialect (`{id, name, args}`, the arguments as an object), through `readableTurns`, into the app's
 * transcript with the renderer the app registers for `generate_image`. The answers are in the
 * contract's shape exactly (shared/generate-image.ts), as the server stores them. The server is
 * faked at the HTTP boundary only, answering an attachment's address as the real one does.
 */

const PICTURE = "5b0e6f1c-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
const NAME = "retro-teal-offsite-logo.png";
const PROMPT =
  "A retro logo for our team offsite: teal and cream, a sun over hills, the words OFFSITE 2026";

const server = setupServer(
  http.head(
    "*/api/v2/organizations/:organizationId/attachments/:id",
    () => new HttpResponse(null, { status: 200 }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

const made = (extra: object = {}) => ({
  ok: true,
  image: {
    attachmentId: PICTURE,
    name: NAME,
    mimeType: "image/png",
    sizeBytes: 1_482_113,
    url: `/api/attachments/${PICTURE}`,
    width: 1024,
    height: 1024,
  },
  model: { id: "gpt-image-2", label: "GPT Image 2", vendor: "openai" },
  prompt: PROMPT,
  ...extra,
});

/** A conversation in which the person asked for a picture and the Bot called `generate_image`. */
function storedThread(
  // An object as the store keeps a finished call's, or the text of arguments still arriving.
  args: Record<string, unknown> | string,
  answer: unknown | undefined,
  after?: string,
) {
  return [
    {
      id: "u1",
      role: "user",
      content: "Make a logo for our offsite, retro, teal",
    },
    {
      id: "a1",
      role: "assistant",
      content: null,
      toolCalls: [{ id: "call_image", name: GENERATE_IMAGE_TOOL, args }],
    },
    ...(answer === undefined
      ? []
      : [
          {
            id: "r1",
            role: "tool",
            toolCallId: "call_image",
            content:
              typeof answer === "string" ? answer : JSON.stringify(answer),
          },
        ]),
    ...(after ? [{ id: "a2", role: "assistant", content: after }] : []),
  ];
}

function draw(stored: unknown[], busy = false) {
  const { messages, unreadable } = readableTurns(stored);
  expect(unreadable).toBe(0);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <CopilotKitProvider>
        <GenerateImageTool />
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return Object.assign(
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
    { router },
  );
}

const ADDRESS = () => attachmentAddress(`/api/attachments/${PICTURE}`);

test("while the picture is being made, the card is there at its shape, with the prompt", async () => {
  const view = draw(
    storedThread({ prompt: PROMPT, aspect: "portrait" }, undefined),
    true,
  );
  const card = await view.findByRole("figure", { name: "Making the image" });
  expect(card.getAttribute("aria-busy")).toBe("true");
  expect(within(card).getByRole("status").textContent).toBe("Making the image");
  expect(within(card).getByText(PROMPT)).toBeTruthy();
  // Portrait: two wide by three high, and narrowed so it never stands taller than 28rem (448px),
  // in a window tall enough that 28rem fits what the chat shows (cards-fit-the-chat.test.tsx holds
  // it to a shorter chat in a real browser).
  const box = card.querySelector('[style*="aspect-ratio"]') as HTMLElement;
  expect(box.style.aspectRatio).toBe("2 / 3");
  expect(card.style.maxWidth).toBe("min(24rem, max(18rem, 298.7px))");
  // Nothing to download yet, and no picture.
  expect(within(card).queryByRole("button", { name: /Download/ })).toBeNull();
  expect(card.querySelector("img")).toBeNull();
});

test("a made picture shows itself, opens full size, names its model and downloads under its name, now and on reload", async () => {
  // A reload draws from the stored thread, which is this same list: drawn twice, from scratch.
  for (let pass = 0; pass < 2; pass += 1) {
    const view = draw(
      storedThread({ prompt: PROMPT }, made(), "Here's your offsite logo."),
    );
    const card = within(
      await view.findByRole("figure", {
        name: `Picture from the Bot: ${NAME}`,
      }),
    );
    const picture = card.getByRole("img", { name: PROMPT });
    expect(picture.getAttribute("src")).toBe(ADDRESS());
    // The same lightbox the person's own pictures open in.
    expect(card.getByRole("button", { name: `Open ${NAME}` })).toBeTruthy();
    const caption = card.getByText("GPT Image 2 · 1024 × 1024");
    expect(caption.getAttribute("title")).toBe("Made with GPT Image 2");
    const download = card.getByRole("button", { name: `Download ${NAME}` });
    expect(download.getAttribute("href")).toBe(ADDRESS());
    expect(download.getAttribute("download")).toBe(NAME);
    // Not a first picture with others to name, so no line about them.
    expect(card.queryByText(/You can also ask for/)).toBeNull();
    // Never folded behind a line: the picture is for the person.
    expect(
      view.container
        .querySelector(`figure[aria-label="Picture from the Bot: ${NAME}"]`)
        ?.closest("details"),
    ).toBeNull();
    cleanup();
  }
});

test("on a person's first picture, the other models they could ask for are named once, quietly", async () => {
  const view = draw(
    storedThread(
      { prompt: PROMPT },
      made({
        otherModels: [
          { id: "gemini-3.1-flash-image", label: "Nano Banana 2" },
          { id: "grok-imagine", label: "Grok Imagine" },
        ],
      }),
    ),
  );
  const card = within(
    await view.findByRole("figure", { name: `Picture from the Bot: ${NAME}` }),
  );
  expect(
    card.getByText(
      "You can also ask for Nano Banana 2 or Grok Imagine by name.",
    ),
  ).toBeTruthy();
});

test("a picture with no size in its answer says its file size instead", async () => {
  const answer = made();
  const { width: _w, height: _h, ...image } = answer.image;
  const view = draw(
    storedThread({ prompt: PROMPT, aspect: "landscape" }, { ...answer, image }),
  );
  const card = await view.findByRole("figure", {
    name: `Picture from the Bot: ${NAME}`,
  });
  expect(within(card).getByText("GPT Image 2 · 1.4 MB")).toBeTruthy();
  // The shape the Bot asked for holds the place.
  const box = card.querySelector('[style*="aspect-ratio"]') as HTMLElement;
  expect(box.style.aspectRatio).toBe("3 / 2");
});

test("a provider that wants the organization verified says so, with the page to do it on", async () => {
  const message =
    "OpenAI needs your organization verified before it makes pictures. Verify it on OpenAI's site, then ask again.";
  const view = draw(
    storedThread(
      { prompt: PROMPT },
      {
        ok: false,
        reason: "needs_verification",
        message,
        fixUrl: "https://platform.openai.com/settings/organization/general",
      },
    ),
  );
  const note = within(
    await view.findByRole("note", {
      name: "The image model needs verification",
    }),
  );
  expect(note.getByText(message)).toBeTruthy();
  const fix = note.getByRole("button", { name: /Verify your organization/ });
  expect(fix.getAttribute("href")).toBe(
    "https://platform.openai.com/settings/organization/general",
  );
  expect(fix.getAttribute("target")).toBe("_blank");
  expect(note.getByText(`Asked for: ${PROMPT}`)).toBeTruthy();
});

test("a used-up image limit says when it resets, in the person's own time, with the plan's page", async () => {
  const now = new Date();
  const nine = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    9,
    0,
  );
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(nine);
  const message =
    "Your ChatGPT plan has made as many pictures as it allows for now.";
  const view = draw(
    storedThread(
      { prompt: PROMPT },
      {
        ok: false,
        reason: "limit_reached",
        message,
        resetsAt: nine.toISOString(),
        fixUrl: "https://chatgpt.com/#pricing",
      },
    ),
  );
  const note = within(
    await view.findByRole("note", { name: "Image limit reached" }),
  );
  expect(note.getByText(message)).toBeTruthy();
  expect(note.getByText(`It resets tomorrow at ${clock}.`)).toBeTruthy();
  expect(
    note
      .getByRole("button", { name: /Upgrade your plan/ })
      .getAttribute("href"),
  ).toBe("https://chatgpt.com/#pricing");
  cleanup();

  // Nobody said when: no time is made up.
  const unsaid = draw(
    storedThread(
      { prompt: PROMPT },
      { ok: false, reason: "limit_reached", message },
    ),
  );
  const plain = await unsaid.findByRole("note", {
    name: "Image limit reached",
  });
  expect(plain.textContent).not.toContain("It resets");
});

test("when a limit resets reads as today, tomorrow or the day, and never as a time already past", () => {
  const now = new Date(2026, 10, 30, 14, 0);
  const at = (days: number, hour: number) =>
    new Date(2026, 10, 30 + days, hour, 30).toISOString();
  const clock = (iso: string) =>
    formatTime(iso, { hour: "numeric", minute: "2-digit" });
  expect(resetsWhen(at(0, 16), now)).toBe(`today at ${clock(at(0, 16))}`);
  expect(resetsWhen(at(1, 1), now)).toBe(`tomorrow at ${clock(at(1, 1))}`);
  const later = formatDate(at(3, 9), {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  expect(resetsWhen(at(3, 9), now)).toBe(`on ${later} at ${clock(at(3, 9))}`);
  expect(resetsWhen(at(0, 9), now)).toBeNull();
  expect(resetsWhen("not a time", now)).toBeNull();
});

for (const [reason, heading, message] of [
  [
    "refused",
    "The image model turned this down",
    "The image model said this prompt goes against its rules. Try describing it differently.",
  ],
  [
    "no_image_model",
    "No image model to use",
    "None of your organization's AI connections can make pictures. An admin can add one that can, such as OpenAI or Google.",
  ],
  [
    "unknown_model",
    "That image model isn't available",
    "Midjourney isn't one of the image models your organization can use. You can use GPT Image 2 or Nano Banana 2.",
  ],
  [
    "too_large",
    "The image was too large to keep",
    "The picture came back larger than OpenBot keeps. Ask for it again, smaller.",
  ],
  [
    "failed",
    "Couldn't make the image",
    "OpenAI didn't answer in time. Try again in a moment.",
  ],
] as const)
  test(`a picture not made (${reason}) says why in plain words, and offers no link it wasn't given`, async () => {
    const view = draw(
      storedThread({ prompt: PROMPT }, { ok: false, reason, message }),
    );
    const note = within(await view.findByRole("note", { name: heading }));
    expect(note.getByText(message)).toBeTruthy();
    expect(note.queryByRole("button")).toBeNull();
    expect(view.queryByRole("figure")).toBeNull();
  });

/*
 * FOUND BY THE END-TO-END TEST. With no image model, the card's way to fix it is OpenBot's own
 * settings page, and the button read "Open 127.0.0.1" and opened it in a new tab: a link was named
 * by its address. It says what the person does there, and a page of OpenBot opens in place.
 */
test("no image model offers to connect one, on OpenBot's own page, opened in place", async () => {
  const message =
    "None of the AI you use in OpenBot can make images. Connect an OpenAI or Gemini key in Settings, under AI providers, to make them.";
  const view = draw(
    storedThread(
      { prompt: PROMPT },
      {
        ok: false,
        reason: "no_image_model",
        message,
        // The app's own address, as the server gives it.
        fixUrl: `${location.origin}/settings/ai-providers`,
      },
    ),
  );
  const note = within(
    await view.findByRole("note", { name: "No image model to use" }),
  );
  const fix = note.getByRole("button", { name: "Connect an image model" });
  expect(fix.textContent).not.toContain("Open");
  expect(fix.getAttribute("href")).toBe("/settings/ai-providers");
  expect(fix.getAttribute("target")).toBeNull();
  fix.click();
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/settings/ai-providers"),
  );
});

for (const [reason, label] of [
  ["needs_verification", "Verify your organization"],
  ["limit_reached", "Upgrade your plan"],
  ["refused", "Read the model's rules"],
] as const)
  test(`a provider's page to fix it (${reason}) is named for what it's for and opens in a new tab`, async () => {
    const view = draw(
      storedThread(
        { prompt: PROMPT },
        {
          ok: false,
          reason,
          message: "The image model can't make this yet.",
          fixUrl: "https://platform.openai.com/settings/organization/general",
        },
      ),
    );
    const fix = await view.findByRole("button", { name: label });
    expect(fix.textContent).not.toContain("platform.openai.com");
    expect(fix.getAttribute("href")).toBe(
      "https://platform.openai.com/settings/organization/general",
    );
    expect(fix.getAttribute("target")).toBe("_blank");
  });

/*
 * FOUND BY THE END-TO-END TEST. A Bot asked another for a picture, and the asked Bot's answer came
 * back under its own face and name, words and picture together (`answerMessageId`). The words sat
 * inside its block, set in beside its face; the picture sat under them at the column's edge, as if
 * the asking Bot had made it. The picture is inside the asked Bot's block, its edge on the words'.
 */
test("a picture another Bot made when asked sits inside that Bot's answer", async () => {
  const view = draw([
    {
      id: "u1",
      role: "user",
      content: "Ask the Stock Picture Agent for a round retro sticker",
    },
    {
      id: "bot-answer:stock-picture-agent:4c6f2c7f-3ad1-4163-9d24-ac1d28641c14",
      role: "assistant",
      content: "Here is the picture of a round retro teal sticker.",
      toolCalls: [
        {
          id: "call_0f3a9c1d2e4b5a6c7d8e9f00_0",
          name: GENERATE_IMAGE_TOOL,
          args: { prompt: PROMPT },
        },
      ],
    },
    {
      id: "call_0f3a9c1d2e4b5a6c7d8e9f00_0:result",
      role: "tool",
      toolCallId: "call_0f3a9c1d2e4b5a6c7d8e9f00_0",
      content: JSON.stringify(made()),
    },
  ]);
  const card = await view.findByRole("figure", {
    name: `Picture from the Bot: ${NAME}`,
  });
  const block = card.closest("[data-answer-from]");
  expect(block?.getAttribute("data-answer-from")).toBe("stock-picture-agent");
  // Set in by the face's width and the gap beside it, as the words are.
  expect(block?.className).toContain("pl-8");
  const words = view.getByText(
    "Here is the picture of a round retro teal sticker.",
  );
  expect(words.closest('[data-speaker="stock-picture-agent"]')).not.toBeNull();
  // A Bot's own picture, not asked of another, stays at the column's edge.
  cleanup();
  const own = draw(storedThread({ prompt: PROMPT }, made()));
  const ownCard = await own.findByRole("figure", {
    name: `Picture from the Bot: ${NAME}`,
  });
  expect(ownCard.closest("[data-answer-from]")).toBeNull();
});

/*
 * FOUND BY THE END-TO-END TEST. While a call's arguments stream, the card is drawn from whatever has
 * arrived: `"aspect":"squ` halfway through a word, nothing yet, or something that is not an object at
 * all. Every one of those draws threw "is not iterable" from the shape lookup, and the transcript
 * logged "[gallery] a component failed to render generate_image" on each chunk until the word was
 * whole. Each is drawn here as the card being made, square until the shape is known, with nothing
 * thrown.
 */
for (const [what, args] of [
  ["half an aspect", '{"prompt":"A retro logo","aspect":"squ'],
  ["an aspect it doesn't know", { prompt: "A retro logo", aspect: "wide" }],
  ["no arguments yet", ""],
  ["arguments that aren't an object", '"A retro'],
  ["a list", "[1, 2"],
  ["a prompt that isn't text", { prompt: { text: "A retro logo" } }],
] as const)
  test(`a picture being made draws from ${what}, square, without failing`, async () => {
    const failures: unknown[][] = [];
    const original = console.error;
    console.error = (...said: unknown[]) => {
      if (
        said.some((part) => /failed to render|not iterable/.test(String(part)))
      )
        failures.push(said);
      original(...said);
    };
    try {
      const view = draw(storedThread(args, undefined), true);
      const card = await view.findByRole("figure", {
        name: "Making the image",
      });
      const box = card.querySelector('[style*="aspect-ratio"]') as HTMLElement;
      expect(box.style.aspectRatio).toBe("1 / 1");
      expect(within(card).getByRole("status").textContent).toBe(
        "Making the image",
      );
      expect(view.queryByText(/Couldn't show/)).toBeNull();
      expect(failures).toEqual([]);
    } finally {
      console.error = original;
    }
  });

test("a call its run ended under, with no answer of its own, says so instead of making forever", async () => {
  // No answer, turn over: the page closed, or the person stopped it.
  const stopped = draw(storedThread({ prompt: PROMPT }, undefined));
  expect(
    await stopped.findByRole("note", {
      name: "Stopped before the image was ready",
    }),
  ).toBeTruthy();
  expect(
    stopped.queryByRole("figure", { name: "Making the image" }),
  ).toBeNull();
  cleanup();

  // The runtime's own answer for a step its run ended under, in its own words.
  const closed = draw(
    storedThread(
      { prompt: PROMPT },
      {
        status: "stopped",
        reason: "run_stopped",
        message: "The run was stopped before this step finished.",
      },
    ),
  );
  const note = within(
    await closed.findByRole("note", { name: "Couldn't make the image" }),
  );
  expect(
    note.getByText("The run was stopped before this step finished."),
  ).toBeTruthy();
});

test("the picture's name in the Bot's words downloads the picture", async () => {
  const view = draw(
    storedThread({ prompt: PROMPT }, made(), `Here it is: [${NAME}](${NAME}).`),
  );
  const link = await view.findByRole("link", { name: NAME });
  expect(link.getAttribute("href")).toBe(ADDRESS());
  expect(link.hasAttribute("download")).toBe(true);
});
