/**
 * A dock card's answers stay in view (src/dock/request-card.tsx): what a card says scrolls in the room the dock gives
 * it, and every button that answers sits below that scrolling body, never in it. Every kind of card, driven through the
 * real card: a question with quick replies, one asked in parts (its choices, Other, its field and its send), an
 * approval, a run paused at its limit, and one answered in its conversation. A send inside the body scrolled out of
 * sight on a phone as soon as the words ran long, and a field inside it sat half under the body's fade.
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

/**
 * A button the card drew: its role, its name, the words inside it, whether it is in the scrolling body, whether it is
 * turned off, and what pressing it does.
 */
type Control = {
  role?: string;
  label: string;
  words: string[];
  inScroll: boolean;
  disabled: boolean;
  onPress?: () => void;
};
let controls: Control[] = [];
/** Every line of words the card shows, in or out of a button. */
let shown: string[] = [];
/** Each answer the card sent. */
let sent: unknown[] = [];
/** Each piece of what the Bot wrote, as drawn. */
let said: { text: string; inScroll: boolean; numberOfLines?: number }[] = [];
/** Each scrolling body, as drawn. */
let scrolls: { scrollEnabled?: boolean; accessible?: boolean }[] = [];

const without = <T>(list: T[], one: T) => {
  const at = list.indexOf(one);
  if (at >= 0) list.splice(at, 1);
};

const InScroll = createContext(false);
const InPress = createContext<Control | null>(null);
const nothing = () => null;
const elementsOf = (children: ReactNode) =>
  Children.toArray(children).filter((child) => isValidElement(child));
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, ...elementsOf(props.children));

mock.module("react-native", () => ({
  View: children,
  // A field notes where it is and its name, as a button does.
  TextInput: (props: { accessibilityLabel?: string }) => {
    const inScroll = useContext(InScroll);
    const control = useRef<Control>({
      role: "textbox",
      label: "",
      words: [],
      inScroll,
      disabled: false,
    }).current;
    Object.assign(control, {
      label: props.accessibilityLabel ?? "",
      inScroll,
    });
    useEffect(() => {
      controls.push(control);
      return () => without(controls, control);
    }, [control]);
    return null;
  },
  ScrollView: (props: {
    children?: ReactNode;
    scrollEnabled?: boolean;
    accessible?: boolean;
  }) => {
    scrolls.push({
      scrollEnabled: props.scrollEnabled,
      accessible: props.accessible,
    });
    return createElement(InScroll.Provider, { value: true }, props.children);
  },
  Pressable: (props: {
    accessibilityRole?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
    children?: ReactNode;
  }) => {
    const inScroll = useContext(InScroll);
    const control = useRef<Control>({
      label: "",
      words: [],
      inScroll,
      disabled: false,
    }).current;
    Object.assign(control, {
      role: props.accessibilityRole,
      label: props.accessibilityLabel ?? "",
      inScroll,
      disabled: Boolean(props.disabled),
      onPress: props.onPress,
    });
    useEffect(() => {
      controls.push(control);
      return () => without(controls, control);
    }, [control]);
    return createElement(InPress.Provider, { value: control }, props.children);
  },
}));
const Text = (props: { children?: ReactNode }) => {
  const control = useContext(InPress);
  const words = Children.toArray(props.children)
    .filter((child) => typeof child === "string" || typeof child === "number")
    .join("");
  useEffect(() => {
    if (!words) return;
    shown.push(words);
    control?.words.push(words);
    return () => {
      without(shown, words);
      if (control) without(control.words, words);
    };
  }, [control, words]);
  return createElement(Fragment, null, ...elementsOf(props.children));
};
mock.module("../../src/components/text", () => ({ Text }));
mock.module("../../src/components/icon", () => ({ Icon: nothing }));
// What the Bot wrote: its words whole, and whether they are in the scrolling body.
mock.module("../../src/components/bot-markdown", () => ({
  BotMarkdown: (props: { text: string; numberOfLines?: number }) => {
    const inScroll = useContext(InScroll);
    said.push({
      text: props.text,
      inScroll,
      numberOfLines: props.numberOfLines,
    });
    return null;
  },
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
  shown = [];
  sent = [];
  said = [];
  scrolls = [];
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
          // An iPhone SE's room and window.
          room: 236,
          windowHeight: 667,
          onReply: () => {},
          onOpenConversation: () => {},
          write: async (_client, _request, given) => {
            sent.push(given);
            return { kind: "done" };
          },
        }),
      ),
    );
  });
  close = () => root.unmount();
  return controls.filter((control) => control.role === "button");
}

const named = (control: Control) =>
  [control.label, ...control.words].filter(Boolean).join(" ");
const button = (name: string) =>
  controls.find(
    (control) => control.role === "button" && named(control).includes(name),
  );
const radios = () =>
  controls.filter((control) => control.role === "radio").map(named);
async function press(name: string) {
  const control = controls.find((one) => named(one).includes(name));
  if (!control?.onPress) throw new Error(`no button named ${name}`);
  expect(control.disabled).toBe(false);
  await act(async () => control.onPress?.());
}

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
  ["a question asked in parts", PARTS, ["Next"]],
  ["an approval", SAMPLE_APPROVAL, ["Allow once", "Deny"]],
  ["a run paused at its limit", SAMPLE_PAUSED, ["Keep going"]],
  [
    "a question answered in its conversation",
    { ...SAMPLE_QUESTIONS[1], answeredIn: "conversation" } as Request,
    ["Answer in the conversation"],
  ],
  /*
   * A connected Bot's own question that lists its answers (the server fills its options from the schema of its
   * answer): answered in its conversation, the way a card a built-in Bot drew there is, by the same rule.
   */
  [
    "a connected Bot's own question with its answers",
    {
      ...SAMPLE_QUESTIONS[1],
      answeredIn: "conversation",
      canAnswer: false,
      options: ["Lisbon", "Porto", "Madrid"],
      interruptId: "int-venue",
      responseSchema: {
        type: "object",
        properties: {
          venue: { type: "string", enum: ["Lisbon", "Porto", "Madrid"] },
        },
        required: ["venue"],
      },
      source: { kind: "interrupt", id: "thread:run:int-venue" },
    } as Request,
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

/*
 * Seen on an iPhone SE: the own-words field of a question asked in parts scrolled with the card's words and sat half
 * under their fade. Only what a card says scrolls: every choice, Other and the field it opens are drawn outside it, as
 * Claude Code's questions offer free text (a choice that opens a field).
 */
test("a question asked in parts draws its choices, Other and its field outside the scrolling body", async () => {
  await draw(PARTS);
  const picks = controls.filter((control) => control.role === "radio");
  expect(picks.map(named)).toEqual(["Yes", "No"]);
  expect(picks.filter((pick) => pick.inScroll).map(named)).toEqual([]);
  // The field is drawn once asked for.
  expect(controls.some((control) => control.role === "textbox")).toBe(false);
  expect(button("Other")?.inScroll).toBe(false);
  await press("Other");
  const fields = controls.filter((control) => control.role === "textbox");
  expect(fields.map((field) => [field.label, field.inScroll])).toEqual([
    ["Renewals, in your own words", false],
  ]);
  expect(button("Other")).toBeUndefined();
});

/*
 * On a short phone what a card says can show as little as its title and a faded line. All of it is still there, in
 * one scrolling body that a drag moves and that VoiceOver reads through (a scroll view's words are read, and scrolled
 * to, whether or not they are on screen), never cut to a line count.
 */
test("what a question in parts says is drawn whole in a scrolling body a drag and VoiceOver reach", async () => {
  const message =
    "The comparison covers the last two quarters. A few deals closed early or changed owner, so I'd rather ask than guess.";
  await draw({ ...PARTS, message } as unknown as Request);
  expect(said).toEqual([
    { text: message, inScroll: true, numberOfLines: undefined },
  ]);
  expect(shown.includes(PARTS.subject)).toBe(true);
  expect(scrolls.length).toBeGreaterThan(0);
  expect(
    scrolls.every(
      (one) => one.scrollEnabled !== false && one.accessible !== true,
    ),
  ).toBe(true);
});

test("a part with no options is its field, outside the scrolling body", async () => {
  await draw({
    ...PARTS,
    question: {
      parts: [
        { header: "Accounts", question: "Which accounts should I leave out?" },
        { header: "Regions", question: "Which regions?", options: ["EMEA"] },
      ],
    },
  } as unknown as Request);
  const fields = controls.filter((control) => control.role === "textbox");
  expect(fields.map((field) => [field.label, field.inScroll])).toEqual([
    ["Accounts, in your own words", false],
  ]);
});

/*
 * One part at a time, as the web app's dock asks (its questionnaire: "Question 1 of 2", Back, Next, the send on the
 * last). Every part stacked in the dock's room left a small phone showing one part and a sliver of a field, with
 * nothing to say a second question waited below.
 */
test("a question asked in parts asks one part at a time, and says where it stands", async () => {
  await draw(PARTS);
  expect(radios()).toEqual(["Yes", "No"]);
  expect(shown).toContain("Question 1 of 2");
  expect(button("Back")).toBeUndefined();
  expect(button("Send answers")).toBeUndefined();
  expect(button("Next")?.disabled).toBe(true);

  await press("Yes");
  await press("Next");
  expect(radios()).toEqual(["All regions", "EMEA only"]);
  expect(shown).toContain("Question 2 of 2");
  expect(button("Next")).toBeUndefined();
  expect(button("Send answers")?.disabled).toBe(true);
  expect(button("Send answers")?.inScroll).toBe(false);
  expect(button("Back")?.inScroll).toBe(false);

  await press("Back");
  expect(radios()).toEqual(["Yes", "No"]);
  await press("Next");
  await press("EMEA only");
  await press("Send answers");
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent[0])).toContain("Yes");
  expect(JSON.stringify(sent[0])).toContain("EMEA only");
});
