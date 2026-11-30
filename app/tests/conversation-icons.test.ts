import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, renderHook } from "@testing-library/react";
import { CONVERSATION_ICON_PALETTES } from "@/lib/orb-palette";
import {
  conversationIconsKey,
  isIconEmoji,
  readConversationIcons,
  useConversationIcon,
  useConversationIcons,
} from "@/lib/settings/conversation-icons";
import { settleReactWork } from "./settle-react-work";

/*
 * A person can give a conversation its own icon in their sidebar: an icon color or an emoji. It is
 * kept in this browser only, for each signed-in person, and anything stored that can't be read
 * counts as the Bot's own orb.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  cleanup();
  window.localStorage.clear();
});
afterAll(async () => {
  cleanup();
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("reads palettes and emoji", () => {
  expect(
    readConversationIcons('{"c1":{"palette":3},"c2":{"emoji":"🔥"}}'),
  ).toEqual({ c1: { palette: 3 }, c2: { emoji: "🔥" } });
});

test("ignores entries it can't read", () => {
  expect(readConversationIcons(null)).toEqual({});
  expect(readConversationIcons("nope")).toEqual({});
  expect(readConversationIcons("null")).toEqual({});
  expect(readConversationIcons('[{"palette":1}]')).toEqual({});
  expect(
    readConversationIcons(
      '{"a":{"palette":12},"b":{"palette":-1},"c":{"palette":1.5},"d":{"emoji":""},"e":[1],"f":{"palette":2,"emoji":"x"}}',
    ),
  ).toEqual({});
  // One bad entry doesn't cost the good ones.
  expect(
    readConversationIcons('{"a":{"palette":"2"},"b":{"palette":7}}'),
  ).toEqual({ b: { palette: 7 } });
  // Every icon color reads back, and none past the last.
  const last = CONVERSATION_ICON_PALETTES.length - 1;
  expect(
    readConversationIcons(
      `{"last":{"palette":${last}},"past":{"palette":${last + 1}}}`,
    ),
  ).toEqual({ last: { palette: last } });

  // A row whose stored icon is junk shows the Bot's orb, and nothing throws.
  window.localStorage.setItem(
    conversationIconsKey("junk"),
    '{"c1":{"emoji":""}}',
  );
  const { result } = renderHook(() => useConversationIcon("junk", "c1"));
  expect(result.current[0]).toBeNull();
});

test("reads an emoji, a flag, a keycap and a joined emoji, and no other text", () => {
  for (const emoji of ["🔥", "❤️", "👩‍💻", "👍🏽", "🇫🇷", "1️⃣"]) {
    expect(isIconEmoji(emoji)).toBe(true);
  }
  for (const junk of ["x", "hello", "42", "<b>", " ", "→", ""]) {
    expect(isIconEmoji(junk)).toBe(false);
  }
  expect(
    readConversationIcons(
      '{"a":{"emoji":"x"},"b":{"emoji":"hello"},"c":{"emoji":"🇯🇵"},"d":{"emoji":"🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥"}}',
    ),
  ).toEqual({ c: { emoji: "🇯🇵" } });
});

test("a conversation id is only ever a key", () => {
  const icons = readConversationIcons(
    '{"__proto__":{"emoji":"🔥"},"constructor":{"palette":1}}',
  );
  expect(Object.getPrototypeOf(icons)).toBeNull();
  expect(Object.keys(icons).sort()).toEqual(["__proto__", "constructor"]);
  expect(icons.constructor as unknown).toEqual({ palette: 1 });
  expect(Object.getOwnPropertyDescriptor(icons, "__proto__")?.value).toEqual({
    emoji: "🔥",
  });
});

test("sets, replaces and clears an icon", () => {
  const key = conversationIconsKey("u1");
  expect(key).toBe("openbot:conversation-icons:u1");
  const { result } = renderHook(() => useConversationIcon("u1", "c1"));
  expect(result.current[0]).toBeNull();

  act(() => result.current[1]({ palette: 2 }));
  expect(result.current[0]).toEqual({ palette: 2 });
  expect(JSON.parse(window.localStorage.getItem(key) ?? "{}")).toEqual({
    c1: { palette: 2 },
  });

  act(() => result.current[1]({ emoji: "🔥" }));
  expect(result.current[0]).toEqual({ emoji: "🔥" });
  expect(JSON.parse(window.localStorage.getItem(key) ?? "{}")).toEqual({
    c1: { emoji: "🔥" },
  });

  act(() => result.current[1](null));
  expect(result.current[0]).toBeNull();
  expect(JSON.parse(window.localStorage.getItem(key) ?? "{}")).toEqual({});
});

test("updates every reader at once", () => {
  const panel = renderHook(() => useConversationIcon("u-readers", "c1"));
  const list = renderHook(() => useConversationIcons("u-readers"));
  const before = list.result.current;
  list.rerender();
  // The same map until something changes, so a memo'd row doesn't redraw.
  expect(list.result.current).toBe(before);

  act(() => panel.result.current[1]({ emoji: "📌" }));
  expect(list.result.current).toEqual({ c1: { emoji: "📌" } });
});

test("follows another tab", () => {
  const key = conversationIconsKey("u-tabs");
  const { result } = renderHook(() => useConversationIcon("u-tabs", "c1"));
  expect(result.current[0]).toBeNull();

  act(() => {
    window.localStorage.setItem(key, '{"c1":{"palette":5}}');
    window.dispatchEvent(
      new StorageEvent("storage", {
        key,
        newValue: window.localStorage.getItem(key),
      }),
    );
  });
  expect(result.current[0]).toEqual({ palette: 5 });
});

test("keeps each person's icons apart", () => {
  const first = renderHook(() => useConversationIcon("u1", "shared"));
  act(() => first.result.current[1]({ palette: 1 }));
  expect(first.result.current[0]).toEqual({ palette: 1 });

  const second = renderHook(() => useConversationIcon("u2", "shared"));
  expect(second.result.current[0]).toBeNull();

  // Nobody signed in: nothing shows and nothing is kept.
  const nobody = renderHook(() => useConversationIcon(undefined, "shared"));
  expect(nobody.result.current[0]).toBeNull();
  act(() => nobody.result.current[1]({ palette: 3 }));
  expect(nobody.result.current[0]).toBeNull();
});

test("keeps the choice in the page when storage refuses", () => {
  // A private window, or blocked site data: storage reads, but refuses to keep anything.
  const storage = window.localStorage;
  const own = Object.getOwnPropertyDescriptor(window, "localStorage");
  if (!own) throw new Error("happy-dom keeps localStorage on window");
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.getItem(key),
      setItem: () => {
        throw new DOMException("Refused", "QuotaExceededError");
      },
    },
  });
  try {
    const { result } = renderHook(() => useConversationIcon("u-refused", "c1"));
    act(() => result.current[1]({ emoji: "📌" }));
    expect(result.current[0]).toEqual({ emoji: "📌" });
  } finally {
    Object.defineProperty(window, "localStorage", own);
  }
  // Storage really refused: the choice lives only in the page.
  expect(storage.getItem(conversationIconsKey("u-refused"))).toBeNull();
});
