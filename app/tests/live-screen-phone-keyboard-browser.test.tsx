import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import type {
  Browser,
  BrowserContext,
  BrowserType,
  Locator,
  Page,
  WebSocketRoute,
} from "playwright-core";
import { compile } from "tailwindcss";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * TAKING OVER A BOT'S BROWSER ON A PHONE: the phone's keyboard comes up for the Bot's page's text fields, and what is
 * typed, pasted and deleted on it reaches that page.
 *
 * Reported dogfooding on OpenBot Cloud 1.2.14 in the web app on an iPhone, 10 Dec 2026 (Atai, signing in to LinkedIn):
 * the screen could be driven, but tapping the username or password field never raised the keyboard, so there was no
 * way to type or to paste. The live screen is a picture, and a phone raises its keyboard only for a real text field
 * focused inside the tap.
 *
 * An iPhone's screen (390 by 844, touch, a pixel ratio of 3) in Chromium and in WebKit, Safari's engine, with the real
 * `ComputerView` opened full size, as a person taking over sees it. The test is the computer at the other end of the
 * screen's socket, with a real page in a browser of its own: frames are pictures of that page, the person's input is
 * applied to it, and the computer says where its text fields are (`fields`), as the computer does. A second computer
 * speaks as one from before `fields` does: a tap there is a plain click, and the Keyboard button brings the keyboard.
 *
 * And the keyboard comes up for nothing else (Atai, 12 Dec 2026, on an hCaptcha in a sign-up: "any tap brings up the
 * keyboard"). A tap on a button, or on a captcha's box in another site's frame, clicks it with no keyboard, and the
 * keyboard's field never lies over that frame to take the taps meant for it.
 *
 * No browser emulates a phone's on-screen keyboard. What raises one is a real text field taking the focus in the tap,
 * which is what is held here; the keyboard's own keys are sent as a phone's are: characters as text with no key
 * (`insertText`, which is how a phone's keyboard and its suggestions type) and Backspace as the key.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/live-screen-phone-keyboard-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit runs both, as CI does. With OPENBOT_APP_SHOTS=<dir> it
 * saves the phone's screen as live-screen-phone-keyboard-<step>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "https://openbot.test";
const BOT = "fernhill-guide";

/** The Bot's browser's page, as every Bot's starts. */
const PAGE = { width: 1280, height: 800 };
/** An iPhone 15's screen. */
const PHONE = { width: 390, height: 844 };

/** Another site, as a captcha's is: hCaptcha's and reCAPTCHA's boxes are frames from their own sites. */
const CAPTCHA_ORIGIN = "https://captcha.test";

/** The captcha's own page: a box to tick, which is no text field, as a captcha's is. */
const CAPTCHA = `<!doctype html><html><body style="margin:0;background:#f9f9f9;font:28px/1.4 sans-serif">
<label style="display:flex;align-items:center;gap:16px;padding:40px 24px">
<input id="human" type="checkbox" style="width:64px;height:64px;margin:0">I am human</label>
</body></html>`;

/**
 * The Bot's page: a sign-in form, as LinkedIn's is, with a captcha in another site's frame after the password (where
 * Tab from the password goes next), a heading to tap that is no field, and a button that is none either.
 */
const SIGN_IN = `<!doctype html><html><body style="margin:0;background:#fff;color:#111;font:28px/1.4 sans-serif">
<h1 id="heading" style="margin:40px 40px 0;font-size:48px">Sign in</h1>
<form id="form" style="margin:40px;display:flex;flex-direction:column;gap:32px;width:900px">
<input id="user" name="user" autocomplete="off" style="height:96px;font-size:32px;padding:0 16px">
<input id="pass" name="pass" type="password" style="height:96px;font-size:32px;padding:0 16px">
<iframe id="captcha" title="Captcha" src="${CAPTCHA_ORIGIN}/box" style="position:absolute;left:980px;top:150px;width:260px;height:200px;border:0"></iframe>
<button style="height:96px;font-size:32px">Sign in</button>
</form>
<button id="later" type="button" style="position:absolute;left:980px;top:420px;width:260px;height:96px;font-size:28px">Later</button>
<p id="done" style="margin:0 40px"></p>
<script>
document.getElementById("form").addEventListener("submit", (event) => {
  event.preventDefault();
  document.getElementById("done").textContent = "Signed in as " + document.getElementById("user").value;
  document.activeElement.blur();
});
document.getElementById("later").addEventListener("click", () => {
  document.getElementById("later").dataset.pressed = String(Number(document.getElementById("later").dataset.pressed || 0) + 1);
});
</script>
</body></html>`;

const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const BROWSER_STATE = {
  open: true,
  tabs: [
    {
      id: "tab-1",
      url: "https://www.linkedin.com/login",
      title: "Sign in",
      active: true,
    },
  ],
  recorder: {
    connected: false,
    phase: "idle",
    actions: 0,
    narration: "external",
  },
  mine: true,
  recordingIsMine: false,
} as BotBrowserApiState;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "bot-screen-record-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Sent = { type: string; [field: string]: unknown };

/**
 * Where the Bot's page's text fields are and which has the focus, as the computer says it (`fields`): its own text
 * fields only, never another site's frame, which it can't see into; the focus inside one is told as that frame, of
 * kind `frame`.
 */
function readPageFields(remote: Page) {
  return remote.evaluate(() => {
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    };
    const editable = [...document.querySelectorAll("input, textarea")].map(box);
    const active = document.activeElement;
    const otherSite =
      active instanceof HTMLIFrameElement && active.contentDocument === null;
    const focused = otherSite
      ? { ...box(active), kind: "frame" }
      : active?.matches("input, textarea")
        ? {
            ...box(active),
            kind:
              (active as HTMLInputElement).type === "password"
                ? "password"
                : "text",
          }
        : null;
    return { type: "fields", focused, editable };
  });
}

/**
 * The Bot's computer: a real page in a browser of its own, pictured on every change, and the screen's input applied to
 * it. `fields` says whether it is one that tells where the page's fields are.
 */
async function computer(engine: string, fields: boolean) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({ viewport: PAGE });
  await context.route(`${CAPTCHA_ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: CAPTCHA }),
  );
  const remote = await context.newPage();
  await remote.setContent(SIGN_IN);
  await waitUntil(
    () =>
      remote.frames().some((frame) => frame.url().startsWith(CAPTCHA_ORIGIN)),
    "the captcha's frame loaded",
  );
  const sent: Sent[] = [];
  let socket: WebSocketRoute | null = null;
  let wantsFields = false;
  let queue = Promise.resolve();
  /** A picture of the page and, to a screen that asked, where its fields are: after every change. */
  const show = async () => {
    if (!socket) return;
    const data = (
      await remote.screenshot({ type: "jpeg", quality: 70 })
    ).toString("base64");
    socket.send(JSON.stringify({ type: "frame", data, ...PAGE }));
    if (wantsFields) socket.send(JSON.stringify(await readPageFields(remote)));
  };
  /** One thing at a time, in the order it came, as the computer's input queue is. */
  const enqueue = (work: () => Promise<unknown>) => {
    queue = queue.then(work).then(
      () => undefined,
      () => undefined,
    );
    return queue;
  };
  const apply = async (message: Sent) => {
    if (message.type === "fields") {
      wantsFields = true;
      return show();
    }
    if (message.type === "mouse") {
      const x = Number(message.x);
      const y = Number(message.y);
      if (message.event === "moved") await remote.mouse.move(x, y);
      if (message.event === "pressed") {
        await remote.mouse.move(x, y);
        await remote.mouse.down();
      }
      if (message.event === "released") {
        await remote.mouse.move(x, y);
        await remote.mouse.up();
      }
    }
    if (message.type === "key")
      await (message.event === "down"
        ? remote.keyboard.down(String(message.key))
        : remote.keyboard.up(String(message.key)));
    if (message.type === "text")
      await remote.keyboard.insertText(String(message.text));
    return show();
  };
  const serve = (route: WebSocketRoute) => {
    socket = route;
    route.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as Sent;
      sent.push(message);
      void enqueue(() => apply(message));
    });
    route.send(
      JSON.stringify({
        type: "hello",
        confirmFrames: false,
        ...(fields ? { fields: true } : {}),
      }),
    );
    void enqueue(show);
  };
  return {
    remote,
    sent,
    serve,
    settled: () => queue,
    close: () => context.close(),
  };
}

/** The phone, on the Computer beside a conversation, with the person holding control of the Bot's browser. */
async function phone(engine: string, fields: boolean) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const bot = await computer(engine, fields);
  // Closed once the test ends, however it ends: a wait that never comes true never reaches the
  // test's own `finally`. Closing again after that `finally` does nothing.
  atTestEnd(() => bot.close());
  const context: BrowserContext = await browser.newContext({
    viewport: PHONE,
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: engine === "chromium",
  });
  atTestEnd(() => context.close());
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.routeWebSocket(/\/screen$/, (socket) => bot.serve(socket));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/view.js"></script></body></html>`,
      });
    if (path === "/view.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    const computerPath = `/api/v2/organizations/default/computers/${BOT}`;
    if (path === `${computerPath}/screenshot`)
      return route.fulfill({
        json: {
          base64: PIXEL,
          ...PAGE,
          capturedAt: new Date(0).toISOString(),
          url: BROWSER_STATE.tabs[0]?.url,
          title: "Sign in",
        },
      });
    if (path === computerPath)
      return route.fulfill({ json: { botId: BOT, state: "ready" } });
    if (path === `${computerPath}/control`)
      return route.fulfill({
        json: {
          holder: "human",
          since: new Date(0).toISOString(),
          requested: false,
        },
      });
    if (path === `${computerPath}/browser`)
      return route.fulfill({ json: BROWSER_STATE });
    return route.fulfill({ status: 404, json: { error: "not found" } });
  });
  await page.goto(`${ORIGIN}/`);
  const open = page.getByRole("button", {
    name: "Open the Bot's screen full size",
  });
  await open.waitFor();
  await open.tap();
  const canvas = page
    .getByRole("dialog", { name: "The Bot's screen" })
    .locator("canvas");
  await canvas.waitFor({ state: "attached" });
  await waitUntil(
    async () => (await canvas.getAttribute("data-connected")) === "true",
    "the screen connected",
  );
  // Read once the screen is connected, so what only a connected screen draws (the Keyboard button) is styled too.
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await waitUntil(
    () =>
      page.evaluate(() => (document.querySelector("canvas")?.width ?? 0) > 300),
    "the screen drawn wider than 300 pixels",
  );
  return {
    page,
    bot,
    close: async () => {
      await context.close();
      await bot.close();
    },
  };
}

/** The captcha's box, in its own site's frame on the Bot's page. */
function captchaBox(remote: Page): Locator {
  return remote.frameLocator("#captcha").getByRole("checkbox");
}

/** Where on the phone an element of the Bot's page is drawn, in the phone's own pixels. */
async function onPhone(page: Page, remote: Page, target: string | Locator) {
  const box = await steadyBox(
    typeof target === "string" ? remote.locator(target) : target,
  );
  if (!box) throw new Error(`no ${String(target)}`);
  const screen = await steadyBox(
    page.getByRole("dialog", { name: "The Bot's screen" }).locator("canvas"),
  );
  if (!screen) throw new Error("no screen");
  const across = screen.width / PAGE.width;
  const down = screen.height / PAGE.height;
  return {
    x: screen.x + box.x * across,
    y: screen.y + box.y * down,
    width: box.width * across,
    height: box.height * down,
    centre: {
      x: screen.x + (box.x + box.width / 2) * across,
      y: screen.y + (box.y + box.height / 2) * down,
    },
  };
}

/** The text field that has the focus on the phone, and where it is: a real one, or none. */
function focusedField(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!active?.matches("input, textarea, [contenteditable]")) return null;
    const rect = active.getBoundingClientRect();
    return {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
  });
}

/** Whether the phone's focused text field is laid over `box`, so the phone shows that field above its keyboard. */
function over(
  field: { x: number; y: number; width: number; height: number } | null,
  box: { x: number; y: number; width: number; height: number },
) {
  if (!field) return false;
  return (
    Math.abs(field.x - box.x) <= 2 &&
    Math.abs(field.y - box.y) <= 2 &&
    Math.abs(field.width - box.width) <= 2 &&
    Math.abs(field.height - box.height) <= 2
  );
}

/** A paste from the phone's own Paste: the paste event its browser makes on the focused field. */
function paste(page: Page, text: string) {
  return page.evaluate((clip) => {
    const data = new DataTransfer();
    data.setData("text/plain", clip);
    document.activeElement?.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
}

async function shot(page: Page, step: string, engine: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `live-screen-phone-keyboard-${step}-${engine}.png`),
  });
}

describe.skipIf(!asked)("Taking over a Bot's browser on a phone", () => {
  for (const engine of engines) {
    test(`a tap on a text field takes the keyboard, and typing, pasting, Backspace, Tab and Enter reach the Bot's page, in ${engine}`, async () => {
      const { page, bot, close } = await phone(engine, true);
      try {
        await shot(page, "opened", engine);
        // The screen asked where the page's fields are, as a touch screen does.
        expect(bot.sent.some((message) => message.type === "fields")).toBe(
          true,
        );

        // A tap on the heading is no field: no keyboard.
        const heading = await onPhone(page, bot.remote, "#heading");
        await page.touchscreen.tap(heading.centre.x, heading.centre.y);
        await bot.settled();
        expect(await focusedField(page)).toBeNull();

        // A tap on the username field: a real text field has the focus, laid over that field.
        const user = await onPhone(page, bot.remote, "#user");
        await page.touchscreen.tap(user.centre.x, user.centre.y);
        expect(over(await focusedField(page), user)).toBe(true);
        await waitUntil(
          () =>
            bot.remote.evaluate(() => document.activeElement?.id === "user"),
          "the username field focused on the Bot's page",
        );

        // Typed as a phone's keyboard types: text, with no key.
        await page.keyboard.insertText("atai@copilotkit.aix");
        // And Backspace, which a phone's keyboard does send.
        await page.keyboard.press("Backspace");
        await waitUntil(
          async () =>
            (await bot.remote.inputValue("#user")) === "atai@copilotkit.ai",
          "the username typed on the Bot's page, its last character deleted",
        );
        await shot(page, "typing", engine);

        // Tab moves the focus on the Bot's page, and the keyboard's field follows it, still holding the keyboard.
        await page.keyboard.press("Tab");
        const pass = await onPhone(page, bot.remote, "#pass");
        await waitUntil(
          async () => over(await focusedField(page), pass),
          "the phone's focused field over the password field",
        );

        // A password pasted from the phone's clipboard.
        const copied = "correct horse battery staple";
        await paste(page, copied);
        await waitUntil(
          async () => (await bot.remote.inputValue("#pass")) === copied,
          "the pasted password on the Bot's page",
        );
        // Once, as text: never the fill the keyboard's field holds for Backspace.
        await expectSettled(() => bot.remote.inputValue("#user")).toBe(
          "atai@copilotkit.ai",
        );

        // Enter sends the form; the focus leaves the field, and the keyboard goes with it.
        await page.keyboard.press("Enter");
        await waitUntil(
          async () =>
            (await bot.remote.textContent("#done")) ===
            "Signed in as atai@copilotkit.ai",
          "the Bot's page signed in",
        );
        await waitUntil(
          async () => (await focusedField(page)) === null,
          "no text field focused on the phone",
        );
        await shot(page, "signed-in", engine);

        // No key ever went to this page's own shortcuts or to the browser twice: each character once.
        expect(
          bot.sent
            .filter((message) => message.type === "text")
            .map((message) => message.text)
            .join(""),
        ).toBe(`atai@copilotkit.aix${copied}`);
        // The paste went as a paste, for the Bot's page to get a paste event of its own; the typing as typing.
        expect(
          bot.sent
            .filter((message) => message.type === "text" && message.paste)
            .map((message) => message.text),
        ).toEqual([copied]);
      } finally {
        await close();
      }
    }, 90_000);

    test(`a tap on a button or on a captcha in another site's frame clicks it, and raises no keyboard, in ${engine}`, async () => {
      const { page, bot, close } = await phone(engine, true);
      try {
        const keyboardButton = page.getByRole("button", { name: "Keyboard" });
        await expectSettled(() =>
          keyboardButton.getAttribute("aria-pressed"),
        ).toBe("false");

        // The page's own button: pressed on the Bot's page, and no keyboard on the phone.
        const later = await onPhone(page, bot.remote, "#later");
        await page.touchscreen.tap(later.centre.x, later.centre.y);
        await waitUntil(
          () =>
            bot.remote.evaluate(
              () => document.getElementById("later")?.dataset.pressed === "1",
            ),
          "the Bot's page's button pressed",
        );
        expect(await focusedField(page)).toBeNull();

        // The captcha's box, in its own site's frame: ticked, and no keyboard.
        const box = captchaBox(bot.remote);
        const human = await onPhone(page, bot.remote, box);
        await page.touchscreen.tap(human.centre.x, human.centre.y);
        await waitUntil(() => box.isChecked(), "the captcha ticked");
        await bot.settled();
        expect(await focusedField(page)).toBeNull();
        await shot(page, "captcha-ticked", engine);

        // And every tap after reaches it too: nothing of this page's has come to lie over it.
        await page.touchscreen.tap(human.centre.x, human.centre.y);
        await waitUntil(
          async () => !(await box.isChecked()),
          "the captcha unticked by a second tap",
        );
        expect(await focusedField(page)).toBeNull();
      } finally {
        await close();
      }
    }, 90_000);

    test(`the keyboard that follows the focus into another site's frame never covers it, in ${engine}`, async () => {
      const { page, bot, close } = await phone(engine, true);
      try {
        // A tap on the password field raises the keyboard over it.
        const pass = await onPhone(page, bot.remote, "#pass");
        await page.touchscreen.tap(pass.centre.x, pass.centre.y);
        expect(over(await focusedField(page), pass)).toBe(true);
        await waitUntil(
          () =>
            bot.remote.evaluate(() => document.activeElement?.id === "pass"),
          "the password field focused on the Bot's page",
        );

        // Tab, as the phone's Next sends it: the focus goes into the captcha's frame, and the keyboard stays up.
        await page.keyboard.press("Tab");
        await waitUntil(
          () =>
            bot.remote.evaluate(() => document.activeElement?.id === "captcha"),
          "the focus in the captcha's frame on the Bot's page",
        );
        await bot.settled();
        expect(await focusedField(page)).not.toBeNull();

        // A tap on the captcha's box ticks it: the keyboard's field, laid where the focus went, takes no tap.
        const box = captchaBox(bot.remote);
        const human = await onPhone(page, bot.remote, box);
        await page.touchscreen.tap(human.centre.x, human.centre.y);
        await waitUntil(() => box.isChecked(), "the captcha ticked");
      } finally {
        await close();
      }
    }, 90_000);

    test(`a computer that doesn't say where its fields are: a tap is a plain click, and the Keyboard button brings the keyboard, in ${engine}`, async () => {
      const { page, bot, close } = await phone(engine, false);
      try {
        expect(bot.sent.some((message) => message.type === "fields")).toBe(
          false,
        );
        // A tap on the username field focuses it on the Bot's page, and raises nothing on the phone: this computer
        // can't say whether that was a field or a captcha.
        const user = await onPhone(page, bot.remote, "#user");
        await page.touchscreen.tap(user.centre.x, user.centre.y);
        await waitUntil(
          () =>
            bot.remote.evaluate(() => document.activeElement?.id === "user"),
          "the username field focused on the Bot's page",
        );
        expect(await focusedField(page)).toBeNull();

        // The Keyboard button raises it, and what is typed reaches the field.
        const keyboardButton = page.getByRole("button", { name: "Keyboard" });
        await keyboardButton.tap();
        expect(await focusedField(page)).not.toBeNull();
        await waitUntil(
          async () =>
            (await keyboardButton.getAttribute("aria-pressed")) === "true",
          "the Keyboard button shown pressed",
        );
        await shot(page, "keyboard-button", engine);
        await page.keyboard.insertText("atai");
        await page.keyboard.press("Backspace");
        await waitUntil(
          async () => (await bot.remote.inputValue("#user")) === "ata",
          "the username typed on the Bot's page, its last character deleted",
        );

        // A tap on the captcha while it is up still ticks the captcha, and leaves the keyboard up.
        const box = captchaBox(bot.remote);
        const human = await onPhone(page, bot.remote, box);
        await page.touchscreen.tap(human.centre.x, human.centre.y);
        await waitUntil(() => box.isChecked(), "the captcha ticked");
        expect(await focusedField(page)).not.toBeNull();

        // Pressed again, it puts the keyboard away.
        await keyboardButton.tap();
        await waitUntil(
          async () => (await focusedField(page)) === null,
          "the keyboard put away",
        );
        await waitUntil(
          async () =>
            (await keyboardButton.getAttribute("aria-pressed")) === "false",
          "the Keyboard button shown not pressed",
        );
      } finally {
        await close();
      }
    }, 90_000);
  }
});
