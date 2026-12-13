// What a Bot's task does in a tab of the person's browser: open it in the conversation's tab group, put the mark on
// it, read it, and click or type with real input through Chrome's debugger, attached only for the action.
import type {
  RecorderBrowserPage,
  RecorderBrowserTask,
} from "../../shared/generated/recorder";
import { siteOf } from "../../shared/sites";
import type { BotSession } from "../../shared/storage";
import { type Located, type PageRead, pageAgent } from "./page-script";
import { clipText, PAGE_ELEMENTS_MAX, REFUSED } from "./rules";
import { changeSession } from "./sessions";

/** How long a page may take to load before the Bot is told it was slow. */
const LOAD_MS = 20_000;
/** A moment for a page to settle after it loaded or after a click: scripts that draw after load. */
const SETTLE_MS = 400;

/** A task that could not be done, with what broke in plain words. */
export class TaskRefused extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for the tab to finish loading (and to leave about:blank, for a tab just opened), then a moment more. */
async function settle(
  tabId: number,
  opening = false,
): Promise<chrome.tabs.Tab> {
  const deadline = Date.now() + LOAD_MS;
  await sleep(opening ? 100 : SETTLE_MS);
  while (true) {
    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      throw new TaskRefused(REFUSED.tabGone);
    }
    const blank = !tab.url || tab.url === "about:blank";
    if (tab.status === "complete" && !(opening && blank && tab.pendingUrl)) {
      await sleep(SETTLE_MS);
      return chrome.tabs.get(tabId);
    }
    if (Date.now() > deadline) throw new TaskRefused(REFUSED.slow);
    await sleep(150);
  }
}

/** Puts the Bot's mark on the tab's page, or renames the one there. A page the Recorder can't script (an error page)
 * goes without. */
export async function markTab(tabId: number, botName: string): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (name: string) => {
        (globalThis as { __openbotBotMarkName?: string }).__openbotBotMarkName =
          name;
      },
      args: [botName],
    });
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ["bot-mark.js"],
    });
  } catch {
    // Not a page the Recorder may script, or it is navigating: the next load puts the mark on.
  }
}

/** Takes the Bot's mark off the tab's page. */
export async function unmarkTab(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => {
        (
          globalThis as { __openbotBotMark?: { remove(): void } }
        ).__openbotBotMark?.remove();
      },
    });
  } catch {
    // Closed, or not a page the Recorder may script: there is no mark to take away.
  }
}

/** Names and colours the conversation's group, when the person let the Recorder manage tab groups. */
async function nameGroup(groupId: number, botName: string): Promise<void> {
  try {
    if (!(await chrome.permissions.contains({ permissions: ["tabGroups"] })))
      return;
    await chrome.tabGroups.update(groupId, { title: botName, color: "blue" });
  } catch {
    // The group closed meanwhile; the next tab makes a new one.
  }
}

/** Names every group a Bot's session has: called when the person grants tab groups after their tabs opened. */
export async function nameGroups(sessions: BotSession[]): Promise<void> {
  for (const session of sessions)
    if (session.groupId !== undefined)
      await nameGroup(session.groupId, session.botName);
}

/** Puts the tab into the conversation's group, making the group with its first tab. No permission is needed for that;
 * naming it needs `tabGroups`. */
async function group(tabId: number, session: BotSession): Promise<void> {
  let groupId: number | undefined;
  if (session.groupId !== undefined) {
    try {
      groupId = await chrome.tabs.group({
        tabIds: [tabId],
        groupId: session.groupId,
      });
    } catch {
      groupId = undefined;
    }
  }
  if (groupId === undefined) {
    try {
      groupId = await chrome.tabs.group({ tabIds: [tabId] });
    } catch {
      return;
    }
  }
  await changeSession(session.sessionId, (stored) => {
    stored.groupId = groupId;
  });
  if (groupId !== session.groupId) await nameGroup(groupId, session.botName);
  session.groupId = groupId;
}

/** Opens the address in a new tab of the conversation's group, behind the tab the person is on, and waits for it. */
export async function openTab(
  url: string,
  session: BotSession,
): Promise<number> {
  const tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id;
  if (tabId === undefined) throw new TaskRefused(REFUSED.tabGone);
  await changeSession(session.sessionId, (stored) => {
    if (!stored.tabIds.includes(tabId)) stored.tabIds.push(tabId);
  });
  session.tabIds.push(tabId);
  await group(tabId, session);
  await settle(tabId, true);
  return tabId;
}

/** The tab a read, click or type names: one this session opened, still open, on the approved site. */
export async function sessionTab(
  task: Pick<RecorderBrowserTask, "tabId" | "site">,
  session: BotSession,
): Promise<chrome.tabs.Tab> {
  if (task.tabId === undefined || !session.tabIds.includes(task.tabId))
    throw new TaskRefused(REFUSED.notOurTab);
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(task.tabId);
  } catch {
    throw new TaskRefused(REFUSED.tabGone);
  }
  return tab;
}

/** The page in the tab, as one answer carries it, with fresh refs. */
export async function readPage(tabId: number): Promise<RecorderBrowserPage> {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: pageAgent,
    args: [{ op: "read", max: PAGE_ELEMENTS_MAX }],
  });
  const read = frame?.result as PageRead | undefined;
  if (!read || typeof read !== "object" || !("elements" in read))
    throw new TaskRefused(
      "Couldn't read that page. Try again once it has loaded.",
    );
  const { text, truncated } = clipText(read.text);
  return {
    tabId,
    url: read.url,
    title: read.title.slice(0, 1000),
    site: siteOf(read.url) ?? "",
    text,
    truncated,
    elements: read.elements.map((element) => ({
      ref: element.ref,
      role: element.role.slice(0, 64),
      name: element.name.slice(0, 1000),
      ...(element.type ? { type: element.type.slice(0, 64) } : {}),
    })),
  };
}

async function locate(
  tabId: number,
  ref: string,
  expectName?: string,
): Promise<{ x: number; y: number; editable: boolean }> {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: pageAgent,
    args: [
      {
        op: "locate",
        ref,
        ...(expectName !== undefined ? { expectName } : {}),
      },
    ],
  });
  const located = frame?.result as Located | undefined;
  if (!located || typeof located !== "object" || !("ok" in located))
    throw new TaskRefused(REFUSED.missing);
  if (located.ok) return located;
  if (located.why === "renamed")
    throw new TaskRefused(REFUSED.renamed(located.name, expectName ?? ""));
  throw new TaskRefused(REFUSED[located.why]);
}

/** Runs `work` with Chrome's debugger attached to the tab, and detaches after, whatever happened. */
async function withDebugger<T>(
  tabId: number,
  work: (
    send: (method: string, params?: object) => Promise<unknown>,
  ) => Promise<T>,
): Promise<T> {
  const target = { tabId };
  try {
    await chrome.debugger.attach(target, "1.3");
  } catch {
    throw new TaskRefused(REFUSED.busy);
  }
  try {
    return await work((method, params) =>
      chrome.debugger.sendCommand(
        target,
        method,
        params as Record<string, unknown>,
      ),
    );
  } finally {
    await chrome.debugger.detach(target).catch(() => undefined);
  }
}

/** A real left click at a point of the tab's page, as a person's mouse makes one. */
async function clickAt(
  send: (method: string, params?: object) => Promise<unknown>,
  x: number,
  y: number,
): Promise<void> {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
}

/** Clicks the element `ref` names, refused when it is now called something other than `expectName`. */
export async function click(
  tabId: number,
  ref: string,
  expectName?: string,
): Promise<void> {
  const at = await locate(tabId, ref, expectName);
  await withDebugger(tabId, (send) => clickAt(send, at.x, at.y));
  await settle(tabId);
}

/** Types into the element `ref` names: a click into it, then the text as the keyboard inserts it, then Enter if asked. */
export async function type(
  tabId: number,
  ref: string,
  text: string,
  options: { expectName?: string; submit?: boolean },
): Promise<void> {
  const at = await locate(tabId, ref, options.expectName);
  await withDebugger(tabId, async (send) => {
    await clickAt(send, at.x, at.y);
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: pageAgent,
      args: [{ op: "focus", ref }],
    });
    if (text !== "") await send("Input.insertText", { text });
    if (options.submit) {
      const enter = {
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
      };
      await send("Input.dispatchKeyEvent", {
        type: "keyDown",
        text: "\r",
        ...enter,
      });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
    }
  });
  await settle(tabId);
}

/** Waits for an opened tab, for its first read. */
export { settle };
