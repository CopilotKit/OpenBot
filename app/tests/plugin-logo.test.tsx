import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { DirectoryMark } from "@/components/plugins/directory-mark";
import { GithubMark, PluginLogo } from "@/components/plugins/plugin-logo";
import { OWN_APPS } from "@/lib/plugins/own-apps";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("a missing or broken logo, with no name, uses the plug, and a new URL can load", () => {
  const view = render(<PluginLogo appId={undefined} name="" />);
  expect(view.container.querySelector("svg")).not.toBeNull();
  view.rerender(
    <PluginLogo
      appId={undefined}
      logo="https://example.com/logo.svg"
      name=""
    />,
  );
  const image = view.container.querySelector("img");
  if (!image) throw new Error("Expected the app logo");
  expect(image.getAttribute("src")).toBe("https://example.com/logo.svg");
  fireEvent.error(image);
  expect(view.container.querySelector("img")).toBeNull();
  expect(view.container.querySelector("svg")).not.toBeNull();
  view.rerender(
    <PluginLogo
      appId={undefined}
      logo="https://example.com/new-logo.svg"
      name=""
    />,
  );
  expect(view.container.querySelector("img")?.getAttribute("src")).toBe(
    "https://example.com/new-logo.svg",
  );
});

/*
 * A COLUMN OF LETTERS WHERE THE APP SHIPS THE MARKS. The server keeps no logo for OpenBot's own
 * catalogue apps, and every screen that drew only the server's logo showed "G", "L", "N". Every
 * caller now gets the mark the app ships for the service: OpenBot's catalogue apps as the server
 * lists them (no logo), keyed as it keys them, or named only.
 */
test("where the server has no logo, the mark the app ships for the service; else the initial", () => {
  const src = (props: Parameters<typeof PluginLogo>[0]) => {
    const view = render(<PluginLogo {...props} />);
    const at = view.container.querySelector("img")?.getAttribute("src") ?? "";
    view.unmount();
    return at;
  };
  expect(src({ appId: "linear", logo: null, name: "Linear" })).toEndWith(
    "/brands/linear.svg",
  );
  expect(src({ appId: "composio-gmail", name: "Gmail" })).toEndWith(
    "/brands/gmail.svg",
  );
  expect(src({ appId: "notion", logo: "", name: "Notion" })).toEndWith(
    "/brands/notion.svg",
  );
  // Named only, as a caller that has no key draws it.
  expect(src({ appId: undefined, logo: null, name: "Google Drive" })).toEndWith(
    "/brands/google-drive.svg",
  );
  // The server's own logo comes first.
  expect(
    src({ appId: "linear", logo: "https://logos.test/l.png", name: "Linear" }),
  ).toBe("https://logos.test/l.png");
  // A service the app ships no mark for keeps its initial.
  const exa = render(<PluginLogo appId="exa" logo={null} name="Exa Search" />);
  expect(exa.container.querySelector("img")).toBeNull();
  expect(exa.container.textContent).toBe("E");
});

test("a server logo that fails to load gives way to the shipped mark", () => {
  const view = render(
    <PluginLogo
      appId={undefined}
      logo="https://logos.test/broken.png"
      name="Slack"
    />,
  );
  const image = view.container.querySelector("img");
  if (!image) throw new Error("Expected the server's logo");
  fireEvent.error(image);
  expect(view.container.querySelector("img")?.getAttribute("src")).toEndWith(
    "/brands/slack.svg",
  );
});

/*
 * BROWSE DREW ITS OWN `<img>`. The directory's mark went straight from the broker's logo to the
 * initial, so Slack without a broker logo, or with one that failed to load, was "S" in Browse and
 * its own mark everywhere else. It draws through PluginLogo now: a picture full-bleed in the image
 * box, as before, and the initial on the icon tile once no picture loads.
 */
test("Browse's mark falls back to the mark the app ships, then the initial on its tile", () => {
  const view = render(
    <DirectoryMark
      appId="slack"
      logo="https://broker.test/slack.png"
      name="Slack"
    />,
  );
  const box = () => view.container.querySelector("[data-slot=item-media]");
  expect(box()?.getAttribute("data-variant")).toBe("image");
  const image = box()?.querySelector("img");
  if (!image) throw new Error("Expected the broker's logo");
  expect(image.getAttribute("src")).toBe("https://broker.test/slack.png");
  fireEvent.error(image);
  const shipped = box()?.querySelector("img");
  expect(shipped?.getAttribute("src")).toEndWith("/brands/slack.svg");
  expect(box()?.getAttribute("data-variant")).toBe("image");
  if (shipped) fireEvent.error(shipped);
  expect(box()?.querySelector("img")).toBeNull();
  expect(box()?.textContent).toBe("S");
  expect(box()?.getAttribute("data-variant")).toBe("icon");
  view.unmount();

  const none = render(<DirectoryMark appId="gmail" logo={null} name="Gmail" />);
  expect(none.container.querySelector("img")?.getAttribute("src")).toEndWith(
    "/brands/gmail.svg",
  );
});

/*
 * A BARE LETTER FOR OPENBOT'S OWN APPS. On a Bot's Plugins page Routines and OpenBot settings drew
 * "R" and "O": the server answers `logo: null` for them on purpose, and nothing in the app knew a
 * mark for them. Every app OpenBot runs itself (`OWN_APPS`) draws its feature's glyph, found by its
 * exact key, and a vendor's app that happens to be called "Routines" is not taken for it.
 */
test("every app OpenBot runs itself draws a mark, never a letter", () => {
  const names: Record<(typeof OWN_APPS)[number], string> = {
    routines: "Routines",
    "openbot-settings": "OpenBot settings",
  };
  for (const key of OWN_APPS) {
    const view = render(
      <PluginLogo appId={key} logo={null} name={names[key]} />,
    );
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.querySelector("svg")).not.toBeNull();
    expect(view.container.textContent).toBe("");
    view.unmount();
  }
  const vendor = render(
    <PluginLogo appId="acme-routines" logo={null} name="Routines" />,
  );
  expect(vendor.container.textContent).toBe("R");
});

test("a loaded logo sits on a white tile in dark mode, so a black mark still shows", () => {
  const view = render(
    <PluginLogo
      appId="acme"
      logo="https://example.com/github.svg"
      name="Acme"
    />,
  );
  expect(view.container.querySelector("img")?.className).toContain(
    "dark:bg-white",
  );
});

/*
 * FROM DAVE'S REVIEW: in WebKit, a lazy logo sometimes never started loading and fired no error,
 * so its tile stayed blank and the fallback never took over. A logo loads at once.
 */
test("a logo loads at once, never lazily", () => {
  const view = render(
    <PluginLogo appId="acme" logo="https://example.com/logo.svg" name="Acme" />,
  );
  expect(view.container.querySelector("img")?.getAttribute("loading")).toBe(
    "eager",
  );
});

/*
 * "Draw with tokens, not with pictures": GitHub's bundled mark is a shape in the text color, so it
 * follows light and dark without the white tile a black picture needed.
 */
test("GitHub's bundled mark draws in the text color, with no picture and no white tile", () => {
  const view = render(
    <PluginLogo
      appId="github"
      fallback={<span>fallback</span>}
      logo={GithubMark}
      name="GitHub"
    />,
  );
  expect(view.container.querySelector("img")).toBeNull();
  const mark = view.container.querySelector("[data-slot=github-mark]");
  expect(mark?.getAttribute("fill")).toBe("currentColor");
  expect(mark?.querySelector("[fill]:not([fill=currentColor])")).toBeNull();
  expect(view.container.innerHTML).not.toContain("dark:bg-white");
  expect(view.queryByText("fallback")).toBeNull();
});
