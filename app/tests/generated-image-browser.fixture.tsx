import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GENERATE_IMAGE_TOOL } from "@openbot/shared/generate-image";
import { SEND_FILE_TOOL } from "@openbot/shared/send-file";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { GroupChat } from "@/components/channels/group-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { GenerateImageTool } from "@/lib/copilot/generate-image-tool";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { answerGroupRead, type GroupFixture } from "./conversations-api";
import { PICTURES, SIZES } from "./generated-image-browser.data";

/**
 * A conversation in which a Bot sent a chart from its computer and then made pictures, as it is drawn
 * when opened again, for generated-image-browser.test.tsx to bundle and load in a real browser. Every
 * state of the picture card is here, beside the sent file's card the app already draws: made (a
 * person's first picture, naming the other models), made again (landscape), the provider asking for
 * verification, a refusal, a failure, and a portrait still being made in the turn that is running.
 *
 * The turns are in the history store's own dialect and read through `readableTurns`, as a reload
 * reads them. `?only=making` draws only the turn still being made, for its paint-in, and
 * `?only=streaming` that turn with its arguments still arriving. `?only=handoff`, `?only=no-model`
 * and `?only=group` are described where they are built.
 */
setCurrentOrganization("default");

const only = new URLSearchParams(location.search).get("only");

let turn = 0;
function call(
  ask: string,
  name: string,
  // An object as the store keeps a finished call's, or the text of arguments still arriving.
  args: Record<string, unknown> | string,
  answer: unknown,
  said?: string,
): unknown[] {
  turn += 1;
  const id = `call_${turn}`;
  return [
    { id: `u${turn}`, role: "user", content: ask },
    {
      id: `a${turn}`,
      role: "assistant",
      content: null,
      toolCalls: [{ id, name, args }],
    },
    ...(answer === undefined
      ? []
      : [
          {
            id: `r${turn}`,
            role: "tool",
            toolCallId: id,
            content: JSON.stringify(answer),
          },
        ]),
    ...(said ? [{ id: `s${turn}`, role: "assistant", content: said }] : []),
  ];
}

const picture = (key: keyof typeof PICTURES) => {
  const { id, name, width, height, sizeBytes } = PICTURES[key];
  return {
    attachmentId: id,
    name,
    mimeType: "image/png",
    sizeBytes,
    url: `/api/attachments/${id}`,
    width,
    height,
  };
};

const GPT = { id: "gpt-image-2", label: "GPT Image 2", vendor: "openai" };
const LOGO_PROMPT =
  "A retro logo for our team offsite: a cream sun setting over teal hills, the words OFFSITE 2026 in a rounded serif";
const BANNER_PROMPT =
  "A wide banner of the same logo for the event page, more sky, the sun low on the left";
const POSTER_PROMPT =
  "A tall poster for the offsite's evening, teal sky, string lights over a long table";

const making = call(
  "And a tall poster for the evening?",
  GENERATE_IMAGE_TOOL,
  { prompt: POSTER_PROMPT, aspect: "portrait" },
  undefined,
);

/*
 * `?only=streaming`: the same call with its arguments arriving a piece at a time, as the model
 * streams them, each piece a new transcript: nothing yet, half the prompt, the prompt and half a
 * word of its shape, then all of it.
 */
const POSTER_ARGS = JSON.stringify({
  prompt: POSTER_PROMPT,
  aspect: "portrait",
});
const STREAMED = [
  "",
  '{"prompt":"A tall poster',
  `{"prompt":${JSON.stringify(POSTER_PROMPT)},"aspect":"po`,
  `{"prompt":${JSON.stringify(POSTER_PROMPT)},"aspect":"portr`,
  POSTER_ARGS,
];
// The same ids for every piece, so it is one call growing and not a new call each time.
const streamed = (piece: number) =>
  readableTurns([
    {
      id: "u-streamed",
      role: "user",
      content: "And a tall poster for the evening?",
    },
    {
      id: "a-streamed",
      role: "assistant",
      content: null,
      toolCalls: [
        {
          id: "call_streamed",
          name: GENERATE_IMAGE_TOOL,
          args: STREAMED[piece] ?? POSTER_ARGS,
        },
      ],
    },
  ]).messages;

/*
 * `?only=sizes`: one made picture of each size and shape in `SIZES`, each as the answer gives it,
 * with or without its size.
 */
const sizes = Object.values(SIZES).flatMap((size) =>
  call(
    `Make me ${size.name}.`,
    GENERATE_IMAGE_TOOL,
    { prompt: size.name },
    {
      ok: true,
      image: {
        attachmentId: size.id,
        name: size.name,
        mimeType: "image/png",
        sizeBytes: 4_096,
        url: `/api/attachments/${size.id}`,
        ...(size.sized ? { width: size.width, height: size.height } : {}),
      },
      model: GPT,
      prompt: size.name,
    },
  ),
);

const stored: unknown[] =
  only === "sizes"
    ? sizes
    : only === "making"
      ? making
      : [
          ...call(
            "Send me the Q3 revenue chart you made.",
            SEND_FILE_TOOL,
            { path: "charts/q3-revenue.png" },
            {
              ok: true,
              file: {
                attachmentId: PICTURES.chart.id,
                name: PICTURES.chart.name,
                mimeType: "image/png",
                sizeBytes: PICTURES.chart.sizeBytes,
                url: `/api/attachments/${PICTURES.chart.id}`,
              },
            },
            "Here's the Q3 chart.",
          ),
          ...call(
            "Make a logo for our offsite, retro, teal.",
            GENERATE_IMAGE_TOOL,
            { prompt: LOGO_PROMPT },
            {
              ok: true,
              image: picture("logo"),
              model: GPT,
              prompt: LOGO_PROMPT,
              otherModels: [
                { id: "gemini-3.1-flash-image", label: "Nano Banana 2" },
                { id: "grok-imagine", label: "Grok Imagine" },
              ],
            },
            "Here's a first take on the offsite logo.",
          ),
          ...call(
            "Make it wider for the event page.",
            GENERATE_IMAGE_TOOL,
            {
              prompt: BANNER_PROMPT,
              aspect: "landscape",
              editOf: PICTURES.logo.id,
            },
            {
              ok: true,
              image: picture("banner"),
              model: GPT,
              prompt: BANNER_PROMPT,
            },
          ),
          ...call(
            "Try it with GPT Image 2.5.",
            GENERATE_IMAGE_TOOL,
            { prompt: LOGO_PROMPT, model: "GPT Image 2.5" },
            {
              ok: false,
              reason: "needs_verification",
              message:
                "OpenAI needs your organization verified before it makes pictures. Verify it on OpenAI's site, then ask again.",
              fixUrl:
                "https://platform.openai.com/settings/organization/general",
            },
          ),
          ...call(
            "Put the CEO's face on it.",
            GENERATE_IMAGE_TOOL,
            { prompt: "The offsite logo with a photo of a real person's face" },
            {
              ok: false,
              reason: "refused",
              message:
                "The image model said this prompt goes against its rules. Try describing it differently.",
            },
          ),
          ...call(
            "One more, in black and white.",
            GENERATE_IMAGE_TOOL,
            { prompt: "The offsite logo in black and white" },
            {
              ok: false,
              reason: "failed",
              message: "OpenAI didn't answer in time. Try again in a moment.",
            },
          ),
          ...call(
            "Make three more variations.",
            GENERATE_IMAGE_TOOL,
            { prompt: "A variation of the offsite logo with a crescent moon" },
            {
              ok: false,
              reason: "limit_reached",
              message:
                "Your ChatGPT plan has made as many pictures as it allows for now.",
              resetsAt: new Date(
                new Date().getFullYear(),
                new Date().getMonth(),
                new Date().getDate() + 1,
                9,
                0,
              ).toISOString(),
              fixUrl: "https://chatgpt.com/#pricing",
            },
          ),
          ...making,
        ];

/*
 * `?only=handoff`: the General Assistant asked the Stock Picture Agent for a picture, and the asked
 * Bot's answer came back into the conversation as the server writes one: its words and the picture
 * call it made, under one message whose id names it (`answerMessageId`).
 */
const GA = "general-assistant";
const STOCK = "stock-picture-agent";
const BOTS = [
  { id: GA, name: "General Assistant", avatarSeed: GA },
  { id: STOCK, name: "Stock Picture Agent", avatarSeed: STOCK },
];
const STICKER_PROMPT =
  "A round retro sticker in a teal colour that says OFFSITE, with a slightly worn texture";
const ANSWER = `bot-answer:${STOCK}:4c6f2c7f-3ad1-4163-9d24-ac1d28641c14`;
const handoff = [
  {
    id: "u-handoff",
    role: "user",
    content:
      "Ask the Stock Picture Agent for a round retro sticker that says OFFSITE.",
  },
  {
    id: ANSWER,
    role: "assistant",
    content:
      'Here is the picture of a round retro teal sticker that says "OFFSITE". It has a vintage look with a slightly worn texture.',
    toolCalls: [
      {
        id: "call_8f0c1d2e3a4b5c6d7e8f9a0b_0",
        name: GENERATE_IMAGE_TOOL,
        args: { prompt: STICKER_PROMPT },
      },
    ],
  },
  {
    id: "call_8f0c1d2e3a4b5c6d7e8f9a0b_0:result",
    role: "tool",
    toolCallId: "call_8f0c1d2e3a4b5c6d7e8f9a0b_0",
    content: JSON.stringify({
      ok: true,
      image: picture("logo"),
      model: GPT,
      prompt: STICKER_PROMPT,
    }),
  },
];

/*
 * `?only=no-model`: an organization whose AI reaches no image model, with the way to fix it on
 * OpenBot's own settings page, as the server gives it.
 */
const noModel = call(
  "Make a retro logo badge for our offsite.",
  GENERATE_IMAGE_TOOL,
  { prompt: LOGO_PROMPT },
  {
    ok: false,
    reason: "no_image_model",
    message:
      "None of the AI you use in OpenBot can make images. Connect an OpenAI or Gemini key in Settings, under AI providers, to make them.",
    fixUrl: `${location.origin}/settings/ai-providers`,
  },
);

/*
 * `?only=group`: a group conversation, as its API answers it, where a Bot made a picture and its
 * reply carries the file the server stored, with no size: the real GroupChat draws it.
 */
const GROUP = "group-1";
const group: GroupFixture = {
  bots: BOTS.map(({ id, name }) => ({ id, name })),
  people: [
    { userId: "dana", email: "dana@acme.test", name: "Dana", creator: true },
  ],
  messages: [
    {
      id: "g-1",
      ownerUserId: "dana",
      agentId: null,
      text: "General Assistant, please make a picture of a retro teal poster for our offsite.",
      status: "completed",
      createdAt: "2026-12-01T09:00:00.000Z",
    },
    {
      id: `g-1:${GA}`,
      ownerUserId: "dana",
      agentId: GA,
      text: "Your retro teal offsite poster is ready.",
      status: "completed",
      createdAt: "2026-12-01T09:00:40.000Z",
      files: [
        {
          id: PICTURES.poster.id,
          name: PICTURES.poster.name,
          mimeType: "image/png",
          sizeBytes: PICTURES.poster.sizeBytes,
        },
      ],
    },
  ],
};

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), location.origin).pathname;
  const answered =
    answerGroupRead(input, init, GROUP, group) ??
    answerBotsList(input, init, { visible: BOTS }) ??
    approvalInboxResponse(path, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
  if (answered) return answered;
  if (path === ME_PATH)
    return meResponse({
      user: { id: "dana", email: "dana@acme.test", role: "user" },
    });
  return original(input, init);
}) as typeof fetch;

const { messages } = readableTurns(
  only === "handoff" ? handoff : only === "no-model" ? noModel : stored,
);

function Conversation() {
  // Streaming: the test asks for the next piece with `window.nextPiece()`.
  const [piece, setPiece] = useState(0);
  useEffect(() => {
    (window as { nextPiece?: () => void }).nextPiece = () =>
      setPiece((at) => at + 1);
  }, []);
  if (only === "group")
    return (
      <div className="flex h-svh flex-col bg-background text-foreground">
        <GroupChat channelId={GROUP} />
      </div>
    );
  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <ChatTranscript
        // A finished conversation, except where a picture is still being made.
        busy={only !== "handoff" && only !== "no-model" && only !== "sizes"}
        messages={
          (only === "streaming" ? streamed(piece) : messages) as Message[]
        }
        restoring={false}
      />
    </div>
  );
}

const rootRoute = createRootRoute({ component: Conversation });
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
// Where the app is, for the test: a link to a page of OpenBot moves this, not the browser's tab.
(window as { appPath?: () => string }).appPath = () =>
  router.state.location.pathname;

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <ComputerTools />
        <GenerateImageTool />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
