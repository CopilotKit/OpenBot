import { requireBrowserGuest } from "../../scripts/local-browser/policy";
/**
 * A Bot using the person's own signed-in browser, end to end: the Recorder built as it ships, in a real Chromium, against
 * an OpenBot that serves exactly the two Recorder operations of api/openapi.yaml (takeRecorderBrowserTask and
 * finishRecorderBrowserTask), each request and answer checked against the schemas generated from that spec, so this
 * fake can't drift from the real contract.
 *
 * The bug (Sam, OpenBot Desktop 1.2.13 on OpenBot Cloud): "Can you use my computer's Chrome session for this part?" A
 * Bot had only its own browser, so it couldn't read a page behind his sign-in. Here the page shows its secret only to a
 * browser holding the sign-in cookie, and the cookie is set in this browser alone.
 *
 * Needs Playwright's Chromium, so it runs only when asked:
 *   OPENBOT_APP_BROWSER=1 bun test extension/tests/own-browser.browser.test.ts
 * OWN_BROWSER_SHOTS=<dir> also saves screenshots of the consent page, the mark, the popup and the options page.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import {
  FinishRecorderBrowserTaskBody,
  FinishRecorderBrowserTaskHeader,
  FinishRecorderBrowserTaskParams,
  TakeRecorderBrowserTaskParams,
  TakeRecorderBrowserTaskQueryParams,
  TakeRecorderBrowserTaskResponse,
} from "../../app/src/lib/api/generated/recorder/recorder.zod";
import { BROWSER_TEARDOWN_MS } from "../../app/tests/browser-teardown";
import { buildExtension } from "../scripts/build";
import type {
  RecorderBrowserTask,
  RecorderBrowserTaskResult,
} from "../src/shared/generated/recorder";
import {
  clickAt,
  type DevTools,
  devtools,
  evaluate,
  launchChromium,
  onTarget,
  type Target,
  until,
} from "./support/devtools";

const asked = process.env.OPENBOT_APP_BROWSER === "1";
if (asked) requireBrowserGuest();
const shots = process.env.OWN_BROWSER_SHOTS ?? "";
const TOKEN = "obr_test_connection_token";
const SECRET = "Your balance is 4,210 plum tokens";
const EXTENSION = `chrome-extension://${RECORDER_EXTENSION_ID}`;

/** The OpenBot side: a queue of tasks a Bot asked for, held polls, and the answers the Recorder sent. */
function fakeOpenBot() {
  const queue: RecorderBrowserTask[] = [];
  const leased = new Set<string>();
  const answers = new Map<
    string,
    (result: RecorderBrowserTaskResult) => void
  >();
  const wakes = new Set<() => void>();
  /** Every way a request broke the contract: the test fails on any. */
  const problems: string[] = [];
  const polls: { consented?: boolean }[] = [];
  const problem = (status: number, code: string) =>
    Response.json(
      { type: "about:blank", title: code, status, detail: code, code },
      { status, headers: { "content-type": "application/problem+json" } },
    );
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) {
        problems.push(
          `${request.method} ${url.pathname} without the connection's bearer`,
        );
        return problem(403, "PERMISSION_DENIED");
      }
      const next =
        /^\/api\/v2\/organizations\/([^/]+)\/recorder\/browser-tasks\/next$/.exec(
          url.pathname,
        );
      if (next && request.method === "GET") {
        const raw = Object.fromEntries(url.searchParams);
        const query: Record<string, unknown> = {};
        if (raw.wait !== undefined) query.wait = Number(raw.wait);
        if (raw.consented !== undefined)
          query.consented =
            raw.consented === "true"
              ? true
              : raw.consented === "false"
                ? false
                : raw.consented;
        const checked = TakeRecorderBrowserTaskQueryParams.safeParse(query);
        if (
          !checked.success ||
          Object.keys(raw).some((key) => !["wait", "consented"].includes(key))
        ) {
          problems.push(`takeRecorderBrowserTask query ${url.search}`);
          return problem(400, "INVALID_REQUEST");
        }
        if (
          !TakeRecorderBrowserTaskParams.safeParse({ organizationId: next[1] })
            .success
        )
          problems.push(`takeRecorderBrowserTask organization ${next[1]}`);
        polls.push({
          ...(checked.data.consented !== undefined
            ? { consented: checked.data.consented }
            : {}),
        });
        const deadline = Date.now() + (checked.data.wait ?? 0) * 1_000;
        while (
          queue.length === 0 &&
          Date.now() < deadline &&
          !request.signal.aborted
        ) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(
              resolve,
              Math.max(0, deadline - Date.now()),
            );
            wakes.add(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        const held = { "OpenBot-Long-Poll": String(checked.data.wait ?? 1) };
        const task = request.signal.aborted ? undefined : queue.shift();
        if (!task) return new Response(null, { status: 204, headers: held });
        leased.add(task.id);
        return Response.json(TakeRecorderBrowserTaskResponse.parse(task), {
          headers: { ...held, "cache-control": "private, no-store" },
        });
      }
      const result =
        /^\/api\/v2\/organizations\/([^/]+)\/recorder\/browser-tasks\/([^/]+)\/result$/.exec(
          url.pathname,
        );
      if (result && request.method === "POST") {
        if (
          !FinishRecorderBrowserTaskParams.safeParse({
            organizationId: result[1],
            taskId: result[2],
          }).success
        )
          problems.push(`finishRecorderBrowserTask path ${url.pathname}`);
        if (
          !FinishRecorderBrowserTaskHeader.safeParse({
            "Idempotency-Key":
              request.headers.get("idempotency-key") ?? undefined,
          }).success
        )
          problems.push("finishRecorderBrowserTask without an Idempotency-Key");
        if (
          !request.headers.get("content-type")?.startsWith("application/json")
        )
          problems.push("finishRecorderBrowserTask not sent as JSON");
        const body: unknown = await request.json();
        const parsed = FinishRecorderBrowserTaskBody.strict().safeParse(body);
        if (!parsed.success) {
          problems.push(
            `finishRecorderBrowserTask body: ${parsed.error.message}`,
          );
          return problem(400, "INVALID_REQUEST");
        }
        const taskId = result[2] as string;
        if (!leased.has(taskId))
          return problem(404, "RECORDER_BROWSER_TASK_NOT_FOUND");
        leased.delete(taskId);
        answers.get(taskId)?.(parsed.data as RecorderBrowserTaskResult);
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith("/recorder/me"))
        return Response.json({
          user: { id: "u1", name: "Sam Ortiz", email: "sam@example.com" },
          connectionId: "c1",
        });
      return problem(404, "NOT_FOUND");
    },
  });
  return {
    server,
    problems,
    polls,
    url: `http://127.0.0.1:${server.port}`,
    /** Queues a task as a Bot's tool call would, and resolves the Recorder's answer to it. */
    ask(
      task: Partial<RecorderBrowserTask> &
        Pick<RecorderBrowserTask, "action" | "sessionId" | "site">,
    ) {
      const full: RecorderBrowserTask = {
        id: crypto.randomUUID(),
        botName: "Research Bot",
        leaseMs: 60_000,
        expiresAt: Date.now() + 120_000,
        ...task,
      };
      const answered = new Promise<RecorderBrowserTaskResult>(
        (resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`No answer to ${full.action} in 60 s`)),
            60_000,
          );
          answers.set(full.id, (answer) => {
            clearTimeout(timer);
            resolve(answer);
          });
        },
      );
      queue.push(full);
      for (const wake of [...wakes]) wake();
      wakes.clear();
      return answered;
    },
  };
}

/** The person's own sites: a page that shows its secret only to a signed-in browser, and a form. */
function personalSite() {
  const html = (title: string, body: string) =>
    new Response(
      `<!doctype html><html><head><title>${title}</title>
<style>body{font:15px system-ui;margin:0;padding:72px 32px} label{display:block;margin:12px 0 4px} input{font:inherit;padding:6px}</style>
</head><body>${body}</body></html>`,
      { headers: { "content-type": "text/html" } },
    );
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const signedIn = (request.headers.get("cookie") ?? "").includes(
        "session=signed-in",
      );
      if (url.pathname === "/account")
        return signedIn
          ? html(
              "Your account",
              `<h1>Your account</h1><p>${SECRET}</p><a href="/form">Send a note</a>`,
            )
          : html(
              "Sign in",
              `<h1>Sign in</h1><p>Please sign in to see your account.</p>`,
            );
      if (url.pathname === "/form")
        return html(
          "Send a note",
          `<h1>Send a note</h1><form action="/done">
<label for="name">Your name</label><input id="name" name="name">
<label for="pw">Password</label><input id="pw" name="pw" type="password">
<p><button type="submit">Send</button></p></form>`,
        );
      if (url.pathname === "/done")
        return html(
          "Sent",
          `<h1>Thanks, ${url.searchParams.get("name") ?? ""}</h1>`,
        );
      return new Response("Not found", { status: 404 });
    },
  });
  // localhost, not 127.0.0.1: a site of its own, apart from the OpenBot's.
  return { server, url: `http://localhost:${server.port}` };
}

describe.skipIf(!asked)(
  "a Bot using the person's own signed-in browser",
  () => {
    let dist = "";
    let chromium: Awaited<ReturnType<typeof launchChromium>> | null = null;
    let browser: DevTools | null = null;
    let openbot: ReturnType<typeof fakeOpenBot> | null = null;
    let another: ReturnType<typeof fakeOpenBot> | null = null;
    let site: ReturnType<typeof personalSite> | null = null;

    beforeAll(async () => {
      dist = mkdtempSync(path.join(tmpdir(), "recorder-dist-"));
      const problems = await buildExtension({
        variant: "release",
        outDir: dist,
        quiet: true,
      });
      expect(problems).toEqual([]);
      if (shots) mkdirSync(shots, { recursive: true });
    }, 180_000);

    afterAll(async () => {
      browser?.close();
      await chromium?.close();
      openbot?.server.stop(true);
      another?.server.stop(true);
      site?.server.stop(true);
      if (dist) rmSync(dist, { recursive: true, force: true });
    }, BROWSER_TEARDOWN_MS);

    test("reads a page only this browser's sign-in can see, after the person allows it, and stops when they press Stop", async () => {
      openbot = fakeOpenBot();
      site = personalSite();
      // Signed in only here: a request without this browser's cookie gets the sign-in page.
      expect(await (await fetch(`${site.url}/account`)).text()).not.toContain(
        SECRET,
      );

      chromium = await launchChromium(dist);
      const cdp = await devtools(chromium.url);
      browser = cdp;
      const targets = async () =>
        (await cdp.send<{ targetInfos: Target[] }>("Target.getTargets"))
          .targetInfos;
      const worker = async () =>
        until(
          async () =>
            (await targets()).find(
              (target) =>
                target.type === "service_worker" &&
                target.url === `${EXTENSION}/service-worker.js`,
            ),
          "the Recorder's service worker",
        );
      const inWorker = async <T>(expression: string) =>
        onTarget(cdp, (await worker()).targetId, (session) =>
          evaluate<T>(cdp, session, expression),
        );
      const page = (match: (url: string) => boolean, label: string) =>
        until(
          async () =>
            (await targets()).find(
              (target) => target.type === "page" && match(target.url),
            ),
          label,
        );
      const shoot = async (
        targetId: string,
        name: string,
        options: { width?: number; height?: number; reload?: boolean } = {},
      ) => {
        if (!shots) return;
        await cdp.send("Target.activateTarget", { targetId });
        await onTarget(cdp, targetId, async (session) => {
          if (options.width)
            await cdp.send(
              "Emulation.setDeviceMetricsOverride",
              {
                width: options.width,
                height: options.height ?? 640,
                deviceScaleFactor: 2,
                mobile: false,
              },
              session,
            );
          for (const scheme of ["light", "dark"]) {
            await cdp.send(
              "Emulation.setEmulatedMedia",
              { features: [{ name: "prefers-color-scheme", value: scheme }] },
              session,
            );
            // Loaded again in the scheme, as a person whose browser is set to it opens it.
            if (options.reload !== false)
              await cdp.send("Page.reload", {}, session);
            await Bun.sleep(1_200);
            const { data } = await cdp.send<{ data: string }>(
              "Page.captureScreenshot",
              { format: "png" },
              session,
            );
            writeFileSync(
              path.join(shots, `${name}-${scheme}.png`),
              Buffer.from(data, "base64"),
            );
          }
          await cdp.send(
            "Emulation.setEmulatedMedia",
            { features: [] },
            session,
          );
        });
      };
      /** Presses a button of an extension page, by its words, as the person's click. */
      const press = async (
        targetId: string,
        words: string,
        tries = 3,
      ): Promise<void> => {
        await cdp.send("Target.activateTarget", { targetId });
        // The consent tab is reused for the next question, which loads it again: a press it interrupts is made again.
        try {
          await pressOnce(targetId, words);
        } catch (error) {
          if (tries <= 1 || !String(error).includes("navigated")) throw error;
          await Bun.sleep(300);
          await press(targetId, words, tries - 1);
        }
      };
      const pressOnce = async (targetId: string, words: string) => {
        await onTarget(cdp, targetId, async (session) => {
          const at = await evaluate<{ x: number; y: number }>(
            cdp,
            session,
            `(async () => {
            for (let tries = 0; tries < 100; tries++) {
              const button = [...document.querySelectorAll("button")].find((each) => each.textContent.trim() === ${JSON.stringify(words)});
              if (button && !button.disabled) { const box = button.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; }
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            throw new Error("No button " + ${JSON.stringify(words)});
          })()`,
          );
          await clickAt(cdp, session, at.x, at.y);
        });
      };

      await cdp.send("Target.setDiscoverTargets", { discover: true });
      // The person is signed in to their site in this browser.
      await cdp.send("Storage.setCookies", {
        cookies: [
          {
            name: "session",
            value: "signed-in",
            domain: "localhost",
            path: "/",
          },
        ],
      });
      // The install opens its setup page; this browser is connected to OpenBot as the Recorder stores a connection.
      const setup = await page(
        (url) => url.startsWith(`${EXTENSION}/setup.html`),
        "the setup page",
      );
      await cdp.send("Target.closeTarget", { targetId: setup.targetId });
      const connectTo = (url: string) =>
        inWorker(
          `chrome.storage.local.set({ connection: { openbotUrl: ${JSON.stringify(url)}, token: ${JSON.stringify(TOKEN)}, connectionId: "c1", user: { id: "u1", name: "Sam Ortiz", email: "sam@example.com" }, via: "web", connectedAt: Date.now() } }).then(() => true)`,
        );
      await connectTo(openbot.url);

      // 1. The first time a Bot asks, the Recorder's own page asks the person. Don't allow answers declined.
      const declined = openbot.ask({
        action: "open",
        sessionId: "conversation-1",
        site: "localhost",
        url: `${site.url}/account`,
      });
      const firstAsk = await page(
        (url) => url === `${EXTENSION}/allow.html`,
        "the consent page",
      );
      await shoot(firstAsk.targetId, "consent-page");
      await press(firstAsk.targetId, "Don't allow");
      expect((await declined).outcome).toBe("declined");
      expect(openbot.polls.every((poll) => poll.consented === false)).toBe(
        true,
      );

      // 2. Allow, and the Bot reads the page only this browser's sign-in can see: the regression.
      const opened = openbot.ask({
        action: "open",
        sessionId: "conversation-2",
        site: "localhost",
        url: `${site.url}/account`,
      });
      const secondAsk = await page(
        (url) => url === `${EXTENSION}/allow.html`,
        "the consent page again",
      );
      await press(secondAsk.targetId, "Allow");
      const account = await opened;
      expect(account.outcome).toBe("done");
      expect(account.page?.text).toContain(SECRET);
      expect(account.page?.site).toBe("localhost");
      expect(account.page?.elements.map((element) => element.name)).toContain(
        "Send a note",
      );
      await until(
        () => openbot?.polls.at(-1)?.consented === true,
        "a poll that says the person allowed it",
      );

      // 3. Its tabs land in one group.
      const form = await openbot.ask({
        action: "open",
        sessionId: "conversation-2",
        site: "localhost",
        url: `${site.url}/form`,
      });
      expect(form.outcome).toBe("done");
      const groups = await inWorker<number[]>(
        `Promise.all([${account.page?.tabId}, ${form.page?.tabId}].map((id) => chrome.tabs.get(id).then((tab) => tab.groupId)))`,
      );
      expect(groups[0]).toBeGreaterThan(-1);
      expect(groups[1]).toBe(groups[0] as number);

      // 4. Type and click with real input; a password field is refused.
      const ref = (answer: RecorderBrowserTaskResult, name: string) =>
        answer.page?.elements.find((element) => element.name === name)
          ?.ref as string;
      const formTab = form.page?.tabId as number;
      const password = await openbot.ask({
        action: "type",
        sessionId: "conversation-2",
        site: "localhost",
        tabId: formTab,
        ref: ref(form, "Password"),
        expectName: "Password",
        text: "hunter2",
      });
      expect(password.outcome).toBe("failed");
      expect(password.error).toMatch(/password/i);
      const typed = await openbot.ask({
        action: "type",
        sessionId: "conversation-2",
        site: "localhost",
        tabId: formTab,
        ref: ref(form, "Your name"),
        expectName: "Your name",
        text: "Sam",
      });
      expect(typed.outcome).toBe("done");
      const renamed = await openbot.ask({
        action: "click",
        sessionId: "conversation-2",
        site: "localhost",
        tabId: formTab,
        ref: ref(typed, "Send"),
        expectName: "Delete everything",
      });
      expect(renamed.outcome).toBe("failed");
      const sent = await openbot.ask({
        action: "click",
        sessionId: "conversation-2",
        site: "localhost",
        tabId: formTab,
        ref: ref(typed, "Send"),
        expectName: "Send",
      });
      expect(sent.outcome).toBe("done");
      expect(sent.page?.text).toContain("Thanks, Sam");

      // The mark is on the Bot's page, and the popup and options page show the switch and Stop.
      const botTab = await page(
        (url) => url.startsWith(`${site?.url}/done`),
        "the Bot's tab",
      );
      await shoot(botTab.targetId, "mark-on-page", {
        width: 1100,
        height: 420,
      });
      const popup = await cdp.send<{ targetId: string }>(
        "Target.createTarget",
        { url: `${EXTENSION}/popup.html` },
      );
      await shoot(popup.targetId, "popup", { width: 400, height: 1000 });
      await cdp.send("Target.closeTarget", { targetId: popup.targetId });
      const options = await cdp.send<{ targetId: string }>(
        "Target.createTarget",
        { url: `${EXTENSION}/options.html` },
      );
      await shoot(options.targetId, "options", { width: 900, height: 900 });
      await cdp.send("Target.closeTarget", { targetId: options.targetId });

      // 5. Stop on the mark, a person's click inside its closed shadow root: the next task is stopped, the mark goes.
      await cdp.send("Target.activateTarget", { targetId: botTab.targetId });
      const markButton = async (session: string) => {
        const { root } = await cdp.send<{ root: DomNode }>(
          "DOM.getDocument",
          { depth: -1, pierce: true },
          session,
        );
        const host = findNode(
          root,
          (node) => node.nodeName === "OPENBOT-BOT-MARK",
        );
        return host
          ? findNode(host, (node) => node.nodeName === "BUTTON")
          : null;
      };
      await onTarget(cdp, botTab.targetId, async (session) => {
        const button = await until(
          () => markButton(session),
          "the mark's Stop",
        );
        const { model } = await cdp.send<{ model: { content: number[] } }>(
          "DOM.getBoxModel",
          { nodeId: button.nodeId },
          session,
        );
        const [x1, y1, , , x3, y3] = model.content as [
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        await clickAt(cdp, session, (x1 + x3) / 2, (y1 + y3) / 2);
        await until(
          async () => (await markButton(session)) === null,
          "the mark going away",
        );
      });
      const after = await openbot.ask({
        action: "read",
        sessionId: "conversation-2",
        site: "localhost",
        tabId: formTab,
      });
      expect(after.outcome).toBe("stopped");

      // 6. Connected to another OpenBot, the person is asked again, on a page that names it.
      another = fakeOpenBot();
      await connectTo(another.url);
      const elsewhere = another.ask({
        action: "open",
        sessionId: "conversation-2",
        site: "localhost",
        url: `${site.url}/account`,
      });
      const anotherAsk = await until(async () => {
        const target = (await targets()).find(
          (each) => each.url === `${EXTENSION}/allow.html`,
        );
        if (!target) return undefined;
        const text = await onTarget(cdp, target.targetId, (session) =>
          evaluate<string>(cdp, session, "document.body.innerText"),
        );
        return text.includes(another?.url as string) ? target : undefined;
      }, "the consent page naming the other OpenBot");
      await shoot(anotherAsk.targetId, "consent-page-another");
      await press(anotherAsk.targetId, "Don't allow");
      expect(await elsewhere).toEqual({ outcome: "declined" });
      expect(another.polls.some((poll) => poll.consented)).toBe(false);

      expect(openbot.problems).toEqual([]);
      expect(another.problems).toEqual([]);
    }, 240_000);
  },
);

type DomNode = {
  nodeId: number;
  nodeName: string;
  children?: DomNode[];
  shadowRoots?: DomNode[];
};

function findNode(
  node: DomNode,
  match: (node: DomNode) => boolean,
): DomNode | null {
  if (match(node)) return node;
  for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) {
    const found = findNode(child, match);
    if (found) return found;
  }
  return null;
}
