/**
 * A reply made readable while it is still being written (src/streaming-markdown.ts): what is half written is
 * closed or held back, and a whole reply is left as it is.
 */
import { expect, test } from "bun:test";
import { writtenSoFar } from "../src/streaming-markdown";

test("a whole reply comes back as it is", () => {
  for (const whole of [
    "",
    "Paris today: **foggy**, with a high of 8°C.",
    "See the [Met Office forecast](https://weather.metoffice.gov.uk/forecast/u09tv).",
    "* one\n* two\n\nDone, in `code` and *words*.",
    "```ts\nconst a = 1;\n```\n\nThat is all.",
  ])
    expect(writtenSoFar(whole)).toBe(whole);
});

test("bold still being written is closed where it stops", () => {
  expect(writtenSoFar("Paris today: **foggy, with")).toBe(
    "Paris today: **foggy, with**",
  );
  // The stars alone open nothing yet.
  expect(writtenSoFar("Paris today: **")).toBe("Paris today: ");
  // Half of the closing pair has come.
  expect(writtenSoFar("Paris today: **foggy*")).toBe("Paris today: **foggy**");
});

test("a link reads as its words until its address is whole", () => {
  expect(
    writtenSoFar(
      "according to the [Met Office forecast](https://weather.metoffice.gov.uk/fore",
    ),
  ).toBe("according to the Met Office forecast");
  expect(writtenSoFar("according to the [Met Off")).toBe(
    "according to the Met Off",
  );
  expect(writtenSoFar("![a chart](https://example.test/cha")).toBe("a chart");
});

test("emphasis, strike-through and inline code are closed, and a list's bullet is not emphasis", () => {
  expect(writtenSoFar("It is *very")).toBe("It is *very*");
  expect(writtenSoFar("It is ~~not")).toBe("It is ~~not~~");
  expect(writtenSoFar("Run `npm inst")).toBe("Run `npm inst`");
  expect(writtenSoFar("Run `")).toBe("Run ");
  expect(writtenSoFar("* one\n* two")).toBe("* one\n* two");
  // Stars inside inline code are not markdown.
  expect(writtenSoFar("Use `a * b")).toBe("Use `a * b`");
});

test("a code block still being written is closed, and nothing in it is touched", () => {
  expect(writtenSoFar("Here:\n\n```ts\nconst a = **1")).toBe(
    "Here:\n\n```ts\nconst a = **1\n```",
  );
});

test("an unfinished code block closes with its own kind and length of fence", () => {
  expect(writtenSoFar("~~~md\n```\n**inside")).toBe(
    "~~~md\n```\n**inside\n~~~",
  );
  expect(writtenSoFar("````md\n```\n**inside")).toBe(
    "````md\n```\n**inside\n````",
  );
  expect(writtenSoFar("```md\n``` not the end\n**inside")).toBe(
    "```md\n``` not the end\n**inside\n```",
  );
  expect(writtenSoFar("~~~md\n```\n~~~~\n\nThen **bold")).toBe(
    "~~~md\n```\n~~~~\n\nThen **bold**",
  );
  expect(writtenSoFar("100. Item\n\n     ~~~md\n     **inside")).toBe(
    "100. Item\n\n     ~~~md\n     **inside\n     ~~~",
  );
});

test("only the last paragraph is touched", () => {
  expect(writtenSoFar("A star * alone.\n\nThen **bold")).toBe(
    "A star * alone.\n\nThen **bold**",
  );
});
