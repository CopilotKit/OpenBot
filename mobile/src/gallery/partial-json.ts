/**
 * JSON that may still be arriving: a Bot's tool call streams its arguments a few characters at a time
 * (TOOL_CALL_ARGS), and a card is drawn from them before the last one lands.
 *
 * Reads as much of the text as is whole and closes what is open: an object or an array ends where the
 * text does, a string keeps the letters it has. What can't be told yet is left out rather than guessed:
 * a key with no value, a number at the very end (`12` may be the start of `120`), a half-written
 * `true`, a half-written escape. Text that isn't JSON at all is `undefined`. Whole JSON reads as
 * JSON.parse reads it.
 *
 * It is read again each time more of a card's arguments arrives, so it reads in one pass: no
 * JSON.parse that fails on every half-written text, strings taken a run at a time, and nothing copied
 * out of the text but the strings and numbers themselves.
 */

/** Thrown, never caught outside, where the text can't be JSON. Not an Error: there is no stack to keep. */
const INVALID = Symbol("invalid JSON");

type Read = { value: unknown; complete: boolean };

const QUOTE = 34; // "
const BACKSLASH = 92; // \
const COMMA = 44; // ,
const COLON = 58; // :
const MINUS = 45; // -
const PLUS = 43; // +
const DOT = 46; // .
const OPEN_BRACE = 123; // {
const CLOSE_BRACE = 125; // }
const OPEN_BRACKET = 91; // [
const CLOSE_BRACKET = 93; // ]
const ZERO = 48;
const NINE = 57;
const LOWER_E = 101;
const UPPER_E = 69;
const LOWER_U = 117;

/** What each one-letter escape stands for, by the letter's code. */
const ESCAPES: Record<number, string> = {
  [QUOTE]: '"',
  [BACKSLASH]: "\\",
  47: "/",
  98: "\b",
  102: "\f",
  110: "\n",
  114: "\r",
  116: "\t",
};

/** true, false and null, by their first letter's code. */
const LITERALS: Record<number, { word: string; value: boolean | null }> = {
  116: { word: "true", value: true },
  102: { word: "false", value: false },
  110: { word: "null", value: null },
};

/** Whitespace as a regular expression's `\s` reads it, which is what this reader has always skipped. */
function isSpace(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

const isDigit = (code: number) => code >= ZERO && code <= NINE;

/** A hex digit's value, or -1. */
function hexValue(code: number): number {
  if (code >= ZERO && code <= NINE) return code - ZERO;
  if (code >= 97 && code <= 102) return code - 87; // a-f
  if (code >= 65 && code <= 70) return code - 55; // A-F
  return -1;
}

/** JSON.parse's answer, or nothing when it has none. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function parsePartialJson(text: string): unknown {
  let at = 0;
  const end = text.length;
  // A number ran to the end of the text: on its own, that may be whole JSON (`12`).
  let cutNumber = false;
  const space = () => {
    while (at < end && isSpace(text.charCodeAt(at))) at += 1;
  };

  function value(): Read | undefined {
    space();
    if (at >= end) return undefined;
    const first = text.charCodeAt(at);
    if (first === OPEN_BRACE) return object();
    if (first === OPEN_BRACKET) return array();
    if (first === QUOTE) return string();
    if (first === MINUS || isDigit(first)) return number();
    return literal(first);
  }

  function string(): Read {
    at += 1;
    let out = "";
    // Where the letters not yet added to `out` start: a run of plain letters is added in one piece.
    let run = at;
    while (at < end) {
      const code = text.charCodeAt(at);
      if (code === QUOTE) {
        out += text.slice(run, at);
        at += 1;
        return { value: out, complete: true };
      }
      if (code !== BACKSLASH) {
        at += 1;
        continue;
      }
      out += text.slice(run, at);
      // A half-written escape is left out until the rest of it arrives.
      if (at + 1 >= end) {
        at = end;
        return { value: out, complete: false };
      }
      const escaped = text.charCodeAt(at + 1);
      if (escaped === LOWER_U) {
        if (at + 6 > end) {
          at = end;
          return { value: out, complete: false };
        }
        let unit = 0;
        for (let digit = at + 2; digit < at + 6; digit += 1) {
          const read = hexValue(text.charCodeAt(digit));
          if (read < 0) throw INVALID;
          unit = unit * 16 + read;
        }
        out += String.fromCharCode(unit);
        at += 6;
      } else {
        const read = ESCAPES[escaped];
        if (read === undefined) throw INVALID;
        out += read;
        at += 2;
      }
      run = at;
    }
    out += text.slice(run, end);
    return { value: out, complete: false };
  }

  function number(): Read | undefined {
    // As much as `-?\d*\.?\d*(?:[eE][+-]?\d*)?` takes: Number() says below whether it is a number.
    let stop = at;
    if (text.charCodeAt(stop) === MINUS) stop += 1;
    while (stop < end && isDigit(text.charCodeAt(stop))) stop += 1;
    if (stop < end && text.charCodeAt(stop) === DOT) {
      stop += 1;
      while (stop < end && isDigit(text.charCodeAt(stop))) stop += 1;
    }
    if (stop < end) {
      const code = text.charCodeAt(stop);
      if (code === LOWER_E || code === UPPER_E) {
        stop += 1;
        const sign = text.charCodeAt(stop);
        if (stop < end && (sign === PLUS || sign === MINUS)) stop += 1;
        while (stop < end && isDigit(text.charCodeAt(stop))) stop += 1;
      }
    }
    // At the very end of the text: more digits may follow.
    if (stop >= end) {
      at = end;
      cutNumber = true;
      return undefined;
    }
    const read = Number(text.slice(at, stop));
    if (!Number.isFinite(read)) throw INVALID;
    at = stop;
    return { value: read, complete: true };
  }

  function literal(first: number): Read | undefined {
    const known = LITERALS[first];
    if (!known) throw INVALID;
    const { word } = known;
    let letter = 0;
    while (letter < word.length && at + letter < end) {
      if (text.charCodeAt(at + letter) !== word.charCodeAt(letter))
        throw INVALID;
      letter += 1;
    }
    // The text ended part of the way through the word.
    if (letter < word.length) {
      at = end;
      return undefined;
    }
    at += word.length;
    return { value: known.value, complete: true };
  }

  function array(): Read {
    at += 1;
    const out: unknown[] = [];
    for (;;) {
      space();
      if (at >= end) return { value: out, complete: false };
      if (text.charCodeAt(at) === CLOSE_BRACKET) {
        at += 1;
        return { value: out, complete: true };
      }
      const item = value();
      if (!item) return { value: out, complete: false };
      out.push(item.value);
      if (!item.complete) return { value: out, complete: false };
      space();
      if (at >= end) return { value: out, complete: false };
      const next = text.charCodeAt(at);
      if (next === COMMA) at += 1;
      else if (next !== CLOSE_BRACKET) throw INVALID;
    }
  }

  function object(): Read {
    at += 1;
    const out: Record<string, unknown> = {};
    for (;;) {
      space();
      if (at >= end) return { value: out, complete: false };
      const first = text.charCodeAt(at);
      if (first === CLOSE_BRACE) {
        at += 1;
        return { value: out, complete: true };
      }
      if (first !== QUOTE) throw INVALID;
      const key = string();
      if (!key.complete) return { value: out, complete: false };
      space();
      if (at >= end) return { value: out, complete: false };
      if (text.charCodeAt(at) !== COLON) throw INVALID;
      at += 1;
      const item = value();
      if (!item) return { value: out, complete: false };
      const name = key.value as string;
      // An own property, as JSON.parse makes it: `__proto__` is a key like any other.
      if (name === "__proto__")
        Object.defineProperty(out, name, {
          value: item.value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      else out[name] = item.value;
      if (!item.complete) return { value: out, complete: false };
      space();
      if (at >= end) return { value: out, complete: false };
      const next = text.charCodeAt(at);
      if (next === COMMA) at += 1;
      else if (next !== CLOSE_BRACE) throw INVALID;
    }
  }

  let read: Read | undefined;
  try {
    read = value();
  } catch (error) {
    if (error !== INVALID) throw error;
    // Not JSON as far as this reader goes. JSON.parse reads a little more, a number too large for a
    // double (1e999), and its answer is the answer.
    return parsed(text);
  }
  // Nothing yet, or a number or a word cut off at the end. A number on its own may be whole JSON.
  if (!read) return cutNumber ? parsed(text) : undefined;
  if (!read.complete) return read.value;
  space();
  // Something after a whole value is not JSON.
  return at < end ? undefined : read.value;
}

/** The arguments as an object, when what has arrived reads as one. */
export function partialArguments(
  text: string,
): Record<string, unknown> | undefined {
  const read = parsePartialJson(text);
  return typeof read === "object" && read !== null && !Array.isArray(read)
    ? (read as Record<string, unknown>)
    : undefined;
}
