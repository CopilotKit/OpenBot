/**
 * A card's arguments as they stream in, read by ../src/gallery/partial-json.ts: every prefix of what the Bot sends,
 * read the same as the reader read it before it was made fast (kept below as `reference`), and the cases that matter
 * most while a card is drawn: a string cut off, escapes, numbers, a word cut off, nesting, and \u escapes.
 */
import { expect, test } from "bun:test";
import {
  parsePartialJson,
  partialArguments,
} from "../src/gallery/partial-json";

/** The reader as it was: JSON.parse first, then a character at a time. What it answers is the answer. */
function reference(text: string): unknown {
  class Invalid extends Error {}
  type Read = { value: unknown; complete: boolean };
  try {
    return JSON.parse(text);
  } catch {}
  let at = 0;
  const end = text.length;
  const space = () => {
    while (at < end && /\s/.test(text[at] as string)) at += 1;
  };
  function value(): Read | undefined {
    space();
    if (at >= end) return undefined;
    const first = text[at];
    if (first === "{") return object();
    if (first === "[") return array();
    if (first === '"') return string();
    if (first === "-" || (first !== undefined && first >= "0" && first <= "9"))
      return number();
    return literal();
  }
  function string(): Read {
    at += 1;
    let out = "";
    while (at < end) {
      const char = text[at] as string;
      if (char === '"') {
        at += 1;
        return { value: out, complete: true };
      }
      if (char !== "\\") {
        out += char;
        at += 1;
        continue;
      }
      const escaped = text[at + 1];
      if (escaped === undefined) break;
      if (escaped === "u") {
        const hex = text.slice(at + 2, at + 6);
        if (hex.length < 4) break;
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Invalid();
        out += String.fromCharCode(Number.parseInt(hex, 16));
        at += 6;
        continue;
      }
      const plain: Record<string, string> = {
        '"': '"',
        "\\": "\\",
        "/": "/",
        b: "\b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "\t",
      };
      const read = plain[escaped];
      if (read === undefined) throw new Invalid();
      out += read;
      at += 2;
    }
    at = end;
    return { value: out, complete: false };
  }
  function number(): Read | undefined {
    const match = /^-?\d*\.?\d*(?:[eE][+-]?\d*)?/.exec(text.slice(at));
    const written = match?.[0] ?? "";
    if (at + written.length >= end) {
      at = end;
      return undefined;
    }
    const read = Number(written);
    if (!written || !Number.isFinite(read)) throw new Invalid();
    at += written.length;
    return { value: read, complete: true };
  }
  function literal(): Read | undefined {
    for (const [word, read] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return { value: read, complete: true };
      }
      if (word.startsWith(text.slice(at))) {
        at = end;
        return undefined;
      }
    }
    throw new Invalid();
  }
  function array(): Read {
    at += 1;
    const out: unknown[] = [];
    for (;;) {
      space();
      if (at >= end) return { value: out, complete: false };
      if (text[at] === "]") {
        at += 1;
        return { value: out, complete: true };
      }
      const item = value();
      if (!item) return { value: out, complete: false };
      out.push(item.value);
      if (!item.complete) return { value: out, complete: false };
      space();
      if (at >= end) return { value: out, complete: false };
      if (text[at] === ",") at += 1;
      else if (text[at] !== "]") throw new Invalid();
    }
  }
  function object(): Read {
    at += 1;
    const out: Record<string, unknown> = {};
    for (;;) {
      space();
      if (at >= end) return { value: out, complete: false };
      if (text[at] === "}") {
        at += 1;
        return { value: out, complete: true };
      }
      if (text[at] !== '"') throw new Invalid();
      const key = string();
      if (!key.complete) return { value: out, complete: false };
      space();
      if (at >= end) return { value: out, complete: false };
      if (text[at] !== ":") throw new Invalid();
      at += 1;
      const item = value();
      if (!item) return { value: out, complete: false };
      Object.defineProperty(out, key.value as string, {
        value: item.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      if (!item.complete) return { value: out, complete: false };
      space();
      if (at >= end) return { value: out, complete: false };
      if (text[at] === ",") at += 1;
      else if (text[at] !== "}") throw new Invalid();
    }
  }
  try {
    const read = value();
    if (!read) return undefined;
    space();
    if (read.complete && at < end) return undefined;
    return read.value;
  } catch (error) {
    if (error instanceof Invalid) return undefined;
    throw error;
  }
}

/** Every prefix of `text`, as a stream hands it over, and the whole of it. */
const prefixes = (text: string) =>
  Array.from({ length: text.length + 1 }, (_, size) => text.slice(0, size));

/** Each read the same as the reader before it read it, down to own keys and the order of keys. */
function readsAsBefore(texts: string[]) {
  for (const text of texts) {
    const now = parsePartialJson(text);
    const before = reference(text);
    try {
      expect(now).toStrictEqual(before);
      if (typeof before === "object" && before !== null)
        expect(JSON.stringify(now)).toBe(JSON.stringify(before));
    } catch (failure) {
      throw new Error(`Read differently: ${JSON.stringify(text)}\n${failure}`);
    }
  }
}

/** Arguments the Bots send for cards, and the corners of JSON around them. */
const DOCUMENTS = [
  '{"title":"Weekly sales","points":[{"label":"Mon","value":12},{"label":"Tue","value":18.5}],"unit":"$"}',
  '{"columns":["Name","Score"],"rows":[{"cells":["Ada",3]},{"cells":["Lin",-4.25e2]}],"caption":null}',
  '{ "done" : true , "skipped" : false , "note" : null , "list" : [ true, false, null ] }',
  '{"text":"Line one\\nLine \\"two\\"\\t\\\\ \\/ \\b\\f\\r end"}',
  '{"emoji":"\\ud83d\\ude00 and \\u00e9t\\u00C9","raw":"ünïcödé ✓ 😀"}',
  '{"nested":{"deep":{"deeper":[[1,[2,[3,{"x":[]}]]],{}]}},"after":"yes"}',
  '{"numbers":[0,-0,1e3,1E-3,-12.5E+2,123456789012345678901234567890,0.1]}',
  '{"__proto__":{"polluted":true},"constructor":1,"toString":"x","x":"y"}',
  '{"same":1,"same":2,"other":[1,2],"same":3}',
  '[1,"two",{"three":3},[4],null,true]',
  '"just a string with \\" quote"',
  '  {\n\t"spaced" :\r\n [ 1 , 2 ] \n}  ',
  '{"leading":01,"dot":1.,"exp":1.e5,"neg":-.5}',
  '{"big":1e999}',
  '{"bad":"\\x41"}',
  '{"badHex":"\\u00zz"}',
  '{"control":"tab\there\nnewline"}',
  "{a:1}",
  '{"a":1}}',
  '{"a":tru,"b":2}',
  '{"a":nul}',
  '{"a":-}',
  '{"a":1e}',
  '{"a" 1}',
  "[1 2]",
  '{"a":[1,2,],"b":{}}',
  ' { "nbsp":　true﻿} ',
  "12",
  " -3.5e2 ",
  "true",
  "nul",
  "",
  "   ",
  "hello",
];

test("every prefix of a card's arguments reads as it did before", () => {
  for (const document of DOCUMENTS) readsAsBefore(prefixes(document));
});

test("random arguments, and random damage to them, read as they did before", () => {
  // A seeded generator, so a failure can be run again.
  let seed = 20261130;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pick = <T>(items: readonly T[]) =>
    items[Math.floor(random() * items.length)] as T;
  const strings = [
    "",
    "Revenue",
    'say "hi"',
    "back\\slash",
    "new\nline",
    "tab\t",
    "é ✓ 😀",
    "{[,:]}",
    "\u0001",
  ];
  const value = (depth: number): unknown => {
    const kind = Math.floor(random() * (depth > 3 ? 4 : 6));
    if (kind === 0) return pick(strings);
    if (kind === 1)
      return pick([0, -1, 3.25, 1e21, -0.0005, 42, 1e-7, 123456789]);
    if (kind === 2) return pick([true, false, null]);
    if (kind === 3) return pick(["", "x", "longer words here"]);
    if (kind === 4)
      return Array.from({ length: Math.floor(random() * 4) }, () =>
        value(depth + 1),
      );
    const out: Record<string, unknown> = {};
    for (let key = Math.floor(random() * 4); key > 0; key -= 1)
      out[pick(["title", "points", "value", "a b", "ü", "__proto__x"])] = value(
        depth + 1,
      );
    return out;
  };
  const damage = (text: string) => {
    const at = Math.floor(random() * (text.length + 1));
    const kind = Math.floor(random() * 3);
    if (kind === 0) return text.slice(0, at) + text.slice(at + 1);
    if (kind === 1)
      return (
        text.slice(0, at) +
        pick(['"', "\\", ",", "]", "}", "1", " ", "u", "e"]) +
        text.slice(at)
      );
    return text.slice(0, at) + pick(["\\u12", "tru", "-", "1e", "\\"]);
  };
  for (let round = 0; round < 300; round += 1) {
    const document = JSON.stringify(value(0), null, round % 3 === 0 ? 1 : 0);
    readsAsBefore(prefixes(document));
    readsAsBefore(prefixes(damage(document)));
  }
});

test("a string cut off keeps the letters it has, and an escape cut off is left out", () => {
  expect(parsePartialJson('{"title":"Weekly sa')).toEqual({
    title: "Weekly sa",
  });
  expect(parsePartialJson('{"title":"')).toEqual({ title: "" });
  expect(parsePartialJson('{"title":"a\\')).toEqual({ title: "a" });
  expect(parsePartialJson('{"title":"a\\n')).toEqual({ title: "a\n" });
  expect(parsePartialJson('{"title":"say \\"hi')).toEqual({
    title: 'say "hi',
  });
  // A key cut off is not a key yet.
  expect(parsePartialJson('{"title":"x","po')).toEqual({ title: "x" });
});

test("every escape reads as JSON.parse reads it, and one JSON doesn't know makes it not JSON", () => {
  const text = '{"all":"\\" \\\\ \\/ \\b \\f \\n \\r \\t"}';
  expect(parsePartialJson(text)).toEqual(JSON.parse(text));
  expect(parsePartialJson('{"bad":"\\q"}')).toBeUndefined();
  expect(parsePartialJson('{"bad":"\\q')).toBeUndefined();
});

test("\\u escapes read once all four digits are in, surrogate pairs included", () => {
  expect(parsePartialJson('{"a":"\\u00e9')).toEqual({ a: "é" });
  expect(parsePartialJson('{"a":"\\u00e')).toEqual({ a: "" });
  expect(parsePartialJson('{"a":"x\\u')).toEqual({ a: "x" });
  expect(parsePartialJson('{"a":"\\ud83d\\ude00"}')).toEqual({ a: "😀" });
  // Half a pair, as JSON.parse reads it: the lone surrogate.
  expect(parsePartialJson('{"a":"\\ud83d')).toEqual({ a: "\ud83d" });
  expect(parsePartialJson('{"a":"\\u00G0"}')).toBeUndefined();
});

test("a number is read once something follows it, and not before", () => {
  expect(parsePartialJson('{"value":12')).toEqual({});
  expect(parsePartialJson('{"value":12,')).toEqual({ value: 12 });
  expect(parsePartialJson('{"value":-1.5e3}')).toEqual({ value: -1500 });
  expect(parsePartialJson('{"value":-1.5e')).toEqual({});
  expect(parsePartialJson('{"value":-')).toEqual({});
  expect(parsePartialJson("[1,2.5,-3")).toEqual([1, 2.5]);
  // On its own, a number is whole JSON.
  expect(parsePartialJson("12")).toBe(12);
  expect(parsePartialJson('{"value":1e999}')).toEqual({ value: Infinity });
  expect(parsePartialJson('{"value":1e999,')).toBeUndefined();
  expect(parsePartialJson('{"value":--1,')).toBeUndefined();
});

test("true, false and null cut off part of the way through are left out until they are whole", () => {
  for (const word of ["true", "false", "null"]) {
    for (let size = 1; size < word.length; size += 1) {
      expect(parsePartialJson(`{"a":${word.slice(0, size)}`)).toEqual({});
      expect(parsePartialJson(`[${word.slice(0, size)}`)).toEqual([]);
    }
    expect(parsePartialJson(`{"a":${word}`)).toEqual({ a: JSON.parse(word) });
  }
  expect(parsePartialJson('{"a":tx')).toBeUndefined();
  expect(parsePartialJson('{"a":nulL}')).toBeUndefined();
});

test("arrays and objects inside each other close where the text ends", () => {
  expect(
    parsePartialJson('{"rows":[{"cells":["Ada",3]},{"cells":["Li'),
  ).toEqual({ rows: [{ cells: ["Ada", 3] }, { cells: ["Li"] }] });
  expect(parsePartialJson('{"a":[[1,[2,[3')).toEqual({ a: [[1, [2, []]]] });
  expect(parsePartialJson('{"a":{"b":{"c":')).toEqual({ a: { b: {} } });
  expect(parsePartialJson('{"a":{"b":{}},"c":[')).toEqual({
    a: { b: {} },
    c: [],
  });
  expect(partialArguments('{"a":{"b":[1')).toEqual({ a: { b: [] } });
  expect(partialArguments('[{"a":1}')).toBeUndefined();
});
