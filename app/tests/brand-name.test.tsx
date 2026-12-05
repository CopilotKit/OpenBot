import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BrandName, Trademarked } from "@/components/edition/brand-name";

/**
 * OpenBot's brand marks carry the trademark sign the way open.bot sets it: a small superscript the
 * screen reader skips, so the name is read once and plainly. Any other name stays as it is.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function drawLink(name: string) {
  return render(
    <a href="/">
      <BrandName>{name}</BrandName>
    </a>,
  );
}

test.each(["OpenBot", "OpenBot for Business"])(
  "%s is drawn with a superscript trademark sign that is not read aloud",
  (name) => {
    const view = drawLink(name);
    const link = view.getByRole("link", { name });
    expect(link.textContent).toBe(`${name}™`);
    const sign = link.querySelector("sup");
    expect(sign?.textContent).toBe("™");
    expect(sign?.getAttribute("aria-hidden")).toBe("true");
  },
);

test.each(["Acme Assistant", "OpenBot is ready", "Bots"])(
  "%s is drawn as it is, with no trademark sign",
  (name) => {
    const view = drawLink(name);
    const link = view.getByRole("link", { name });
    expect(link.textContent).toBe(name);
    expect(link.querySelector("sup")).toBeNull();
  },
);

/*
 * Where every OpenBot is marked (OpenBot Cloud's sign-in screen and the OpenBot for Business dialog),
 * the sign follows each OpenBot, in prose as in names, and is never read aloud.
 */
test.each([
  ["OpenBot for Business", "OpenBot™ for Business"],
  ["Self-hosted OpenBot for Business", "Self-hosted OpenBot™ for Business"],
  ["Already have OpenBot at work?", "Already have OpenBot™ at work?"],
  [
    "That's OpenBot Cloud. Sign in above.",
    "That's OpenBot™ Cloud. Sign in above.",
  ],
  ["OpenBot and OpenBot Desktop", "OpenBot™ and OpenBot™ Desktop"],
])("%s is drawn as %s, read as it is written", (words, drawn) => {
  const view = render(
    <a href="/">
      <Trademarked>{words}</Trademarked>
    </a>,
  );
  const link = view.getByRole("link", { name: words });
  expect(link.textContent).toBe(drawn);
  for (const sign of link.querySelectorAll("sup"))
    expect(sign.getAttribute("aria-hidden")).toBe("true");
});

test("words without OpenBot are drawn as they are", () => {
  const view = render(
    <a href="/">
      <Trademarked>Book a demo</Trademarked>
    </a>,
  );
  const link = view.getByRole("link", { name: "Book a demo" });
  expect(link.innerHTML).toBe("Book a demo");
});
