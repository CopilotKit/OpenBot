/**
 * A dock card's answers stay in view (src/dock/request-card.tsx): what a card says scrolls in the room the dock gives
 * it, and every button that answers sits below that scrolling body, never in it. Every kind of card, driven through the
 * real card: a question with quick replies, one asked in parts (its send pinned, its fields scrolling), an approval, a
 * run paused at its limit, and one answered in its conversation. A send inside the body scrolled out of sight on a
 * phone as soon as the words ran long.
 *
 *   cd mobile && bun test ./tests/with-packages/dock-answers-pinned.check.ts
 *
 * Only the native parts are stood in for: React Native's views (a scroll view marks what is drawn inside it, a button
 * notes where it is and the words it holds), the popover, the icons and the native markdown view.
 */
import { afterEach, expect, mock, test } from "bun:test";
import {
  Children,
  createContext,
  createElement,
  Fragment,
  isValidElement,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from "react";
import { iconFakes } from "./icon-fakes";

/** A button the card drew: its role, its name, the words inside it, and whether it is in the scrolling body. */
type Control = {
  role?: string;
  label: string;
  words: string[];
  inScroll: boolean;
};
let controls: Control[] = [];

const InScroll = createContext(false);
const InPress = createContext<Control | null>(null);
const nothing = () => null;
const elementsOf = (children: ReactNode) =>
  Children.toArray(children).filter((child) => isValidElement(child));
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, ...elementsOf(props.children));

mock.module("react-native", () => ({
  View: children,
  TextInput: nothing,
  ScrollView: (props: { children?: ReactNode }) =>
    createElement(InScroll.Provider, { value: true }, props.children),
  Pressable: (props: {
    accessibilityRole?: string;
    accessibilityLabel?: string;
    children?: ReactNode;
  }) => {
    const inScroll = useContext(InScroll);
    const control = useRef<Control>({
      role: props.accessibilityRole,
      label: props.accessibilityLabel ?? "",
      words: [],
      inScroll,
    }).current;
    useEffect(() => {
      controls.push(control);
    }, [control]);
    return createElement(InPress.Provider, { value: control }, props.children);
  },
}));
const Text = (props: { children?: ReactNode }) => {
  const control = useContext(InPress);
  const words = Children.toArray(props.children)
    .filter((child) => typeof child === "string")
    .join("");
  useEffect(() => {
    if (control && words) control.words.push(words);
  }, [control, words]);
  return createElement(Fragment, null, ...elementsOf(props.children));
};
mock.module("../../src/components/text", () => ({ Text }));
mock.module("../../src/components/icon", () => ({ Icon: nothing }));
mock.module("../../src/components/bot-markdown", () => ({
  BotMarkdown: nothing,
}));
mock.module("../../src/approval-lines", () => ({ ApprovalLines: nothing }));
mock.module("../../src/icons", () => iconFakes(nothing));
mock.module("../../src/use-redesign-colors", () => ({
  useRedesignColors: () => null,
}));
mock.module("uniwind", () => ({ useCSSVariable: () => undefined }));
mock.module("heroui-native/popover", () => ({
  Popover: Object.assign(children, {
    Trigger: children,
    Portal: nothing,
    Overlay: nothing,
    Content: nothing,
  }),
}));
mock.module("../../src/dock/request-writes", () => ({
  answer: async () => ({ kind: "done" }),
  checkAgain: async () => undefined,
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const page = {
  nodeType: 9,
  activeElement: null,
  addEventListener() {},
  removeEventListener() {},
};
Object.assign(globalThis, {
  window: globalThis,
  HTMLIFrameElement: class {},
  document: { ...page, documentElement: {} },
});
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);
const { RequestCard } = await import("../../src/dock/request-card");
const { SAMPLE_APPROVAL, SAMPLE_PAUSED, SAMPLE_QUESTIONS } = await import(
  "../../src/dock/samples"
);
type Request = typeof SAMPLE_APPROVAL;

const paint = {
  accent: "#000",
  textFill: "#000",
  arrow: "#fff",
  message: "#eee",
  composer: { choiceFill: "#eee", choiceEdge: "#ccc", choiceInk: "#000" },
} as unknown as Parameters<typeof RequestCard>[0]["paint"];

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
  controls = [];
});

async function draw(request: Request) {
  const root = createRoot({
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: page,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Element);
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(RequestCard, {
          request,
          source: "Pipeline impact",
          paint,
          replyBegun: false,
          onReply: () => {},
          onOpenConversation: () => {},
        }),
      ),
    );
  });
  close = () => root.unmount();
  return controls.filter((control) => control.role === "button");
}

const named = (control: Control) =>
  [control.label, ...control.words].filter(Boolean).join(" ");

const PARTS = {
  ...SAMPLE_QUESTIONS[0],
  id: "parts",
  message: null,
  options: null,
  question: {
    parts: [
      {
        header: "Renewals",
        question: "Should I include renewals in the pipeline comparison?",
        options: ["Yes", "No"],
      },
      {
        header: "Regions",
        question: "Which regions should the comparison cover?",
        options: ["All regions", "EMEA only"],
      },
    ],
  },
} as unknown as Request;

const CARDS: [string, Request, string[]][] = [
  [
    "a question with quick replies",
    SAMPLE_QUESTIONS[0] as Request,
    ["Yes, include them", "No, new business only", "Write a reply"],
  ],
  ["a question asked in parts", PARTS, ["Send answers"]],
  ["an approval", SAMPLE_APPROVAL, ["Allow once", "Deny"]],
  ["a run paused at its limit", SAMPLE_PAUSED, ["Keep going"]],
  [
    "a question answered in its conversation",
    { ...SAMPLE_QUESTIONS[1], answeredIn: "conversation" } as Request,
    ["Answer in the conversation"],
  ],
];

for (const [kind, request, answers] of CARDS)
  test(`${kind}: every answer is pinned below the scrolling body`, async () => {
    const buttons = await draw(request);
    const names = buttons.map(named);
    for (const answer of answers)
      expect(names.some((name) => name.includes(answer))).toBe(true);
    expect(buttons.filter((button) => button.inScroll).map(named)).toEqual([]);
  });

test("a question asked in parts keeps its fields in the scrolling body", async () => {
  await draw(PARTS);
  const picks = controls.filter((control) => control.role === "radio");
  expect(picks.map(named)).toEqual(["Yes", "No", "All regions", "EMEA only"]);
  expect(picks.every((pick) => pick.inScroll)).toBe(true);
});
