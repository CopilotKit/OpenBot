// DEPRECATED (David, 8 Dec 2026): OpenBot is doing nothing more with the browser Recorder extension. No Bot is offered
// the own-browser tools any more (the server's `OWN_BROWSER_TOOLS_OFFERED` is off), so no task is ever queued for this
// loop, and both operations it calls are deprecated in the spec. Kept, unused; never build on it. A Bot uses its own
// browser inside OpenBot.
//
// A Bot using the person's own signed-in browser, through the Recorder already in it.
//
// While this browser is connected to an OpenBot, the service worker long-polls it for the next thing a Bot asked to do
// here (takeRecorderBrowserTask, `wait=25`), does it, and answers (finishRecorderBrowserTask). OpenBot asks the person to
// approve each site before it queues a task; the Recorder holds every task to that site, to tabs it opened for that
// conversation, and to the person's own switch, "Let your Bots use this browser". That switch is off until the person
// allows it on the Recorder's own consent page (allow.html), which only a click of theirs in this browser answers: no web
// page and no server can script an extension page. It is on for one person on one OpenBot: another OpenBot, or another
// person there, asks for itself. A connection that ends takes its running task and its open question with it. The popup
// and the options page show the switch and Stop, and every page a Bot uses carries a mark with Stop
// (content/bot-mark.ts).
//
// Staying awake. Chrome stops an extension's service worker after 30 s with nothing to do, and stops it when a fetch
// takes more than 30 s to answer; extension API calls reset that timer (Chrome 110+), and an alarm wakes a stopped
// worker (every 30 s since Chrome 120). https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
// So each poll waits at most 25 s for OpenBot's answer and is cut at 29 s, the loop touches the extension API at least
// every 20 s while it runs, and an alarm every 30 s, set only while connected, starts the loop again if Chrome stopped
// the worker anyway. Not connected, nothing runs and nothing wakes the worker.
import type { PageResponse, PageToBackground } from "../../protocol/messages";
import {
  finishRecorderBrowserTask,
  type RecorderBrowserTask,
  type RecorderBrowserTaskResult,
  takeRecorderBrowserTask,
} from "../../shared/generated/recorder";
import { OpenBotError, organizationOf } from "../../shared/openbot-client";
import {
  type BotConsentAsk,
  type BotSession,
  type ConnectionRecord,
  readLocal,
  readSession,
  removeLocal,
  removeSession,
  writeLocal,
  writeSession,
} from "../../shared/storage";
import type { ConnectionLoss } from "../connection";
import { currentConnection } from "../connection";
import {
  clipError,
  DECLINED_FOR_MS,
  isOpenBotItself,
  onSite,
  REFUSED,
  refuseTask,
} from "./rules";
import {
  activeSessions,
  changeSession,
  clearSessions,
  forgetTab,
  readSessionById,
  sessionFor,
  sessionOfTab,
  sessionStopped,
  stopSessions,
} from "./sessions";
import {
  click,
  markTab,
  nameGroups,
  openTab,
  readPage,
  sessionTab,
  TaskRefused,
  type,
  unmarkTab,
} from "./tabs";

export const BOT_BROWSER_ALARM = "recorder-bot-browser";
/** The longest OpenBot holds a poll (the server LONG_POLL_MAX_SECONDS). */
const WAIT_SECONDS = 25;
/** A poll is cut here: under the 30 s Chrome gives a fetch before it stops the worker. */
const POLL_CUT_MS = 29_000;
/** How often the running loop touches the extension API, under Chrome's 30 s idle stop. */
const AWAKE_EVERY_MS = 20_000;
/** An OpenBot older than browser tasks has no such route: asked again this much later. */
const OLDER_OPENBOT_MS = 10 * 60_000;
const BACKOFF_MAX_MS = 60_000;

export const BOT_BROWSER_PAGE_TYPES = new Set<string>([
  "page.browser",
  "page.browser.allow",
  "page.browser.stop",
  "page.browser.consent.pending",
  "page.browser.consent",
]);

type BotBrowserDeps = {
  /** Whether the security floor holds this copy (security-floor.ts): nothing is polled while it does. */
  held: () => Promise<boolean>;
  /** A signed-out answer: the recording controller forgets the connection and stops what still runs with it. */
  connectionLost: (loss: ConnectionLoss) => Promise<void>;
};

export type BotBrowserControls = {
  page(message: PageToBackground): Promise<PageResponse>;
  /** Stop pressed on the mark of a tab a Bot uses. */
  markStopped(tabId: number): Promise<void>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Names one connection, from what this copy stored of it: the address, the person, and when it was made. Never an
 * OpenBot's own id for it, which another OpenBot could answer too. */
const connectionKey = (connection: ConnectionRecord): string =>
  JSON.stringify([
    connection.openbotUrl,
    connection.user.id,
    connection.connectedAt,
  ]);

/** The connection `key` names, while it is still the one there is. */
async function stillConnected(key: string): Promise<ConnectionRecord | null> {
  const connection = await currentConnection();
  return connection && connectionKey(connection) === key ? connection : null;
}

const isCurrent = async (connection: ConnectionRecord): Promise<boolean> =>
  (await stillConnected(connectionKey(connection))) !== null;

const CONNECTION_ENDED = "This browser is no longer connected to that OpenBot.";

export function installBotBrowser(deps: BotBrowserDeps): BotBrowserControls {
  /** The running loop's token: a loop runs while it is still the current one. */
  let loop: object | null = null;
  let polling: AbortController | null = null;
  /** The consent page's waiters, by task id. */
  const waiting = new Map<string, (allowed: boolean) => void>();
  let consentTab: number | undefined;

  /** Whether this connection's person let its OpenBot use this browser. A consent that can't be read is none. */
  async function allowed(connection: ConnectionRecord): Promise<boolean> {
    try {
      return ((await readLocal("botBrowser")) ?? []).some(
        (consent) =>
          consent.openbotUrl === connection.openbotUrl &&
          consent.userId === connection.user.id,
      );
    } catch (error) {
      console.error("Recorder: reading who may use this browser failed", error);
      return false;
    }
  }

  /** Turns the switch on or off for this connection's person on its OpenBot, and for nobody else. */
  async function setAllowed(
    connection: ConnectionRecord,
    on: boolean,
  ): Promise<void> {
    const { openbotUrl } = connection;
    const userId = connection.user.id;
    const others = ((await readLocal("botBrowser")) ?? []).filter(
      (consent) =>
        consent.openbotUrl !== openbotUrl || consent.userId !== userId,
    );
    await writeLocal(
      "botBrowser",
      on ? [...others, { openbotUrl, userId }] : others,
    );
  }

  /** What an older version stored named no OpenBot, so it counts for none. */
  async function removeOldConsent(): Promise<void> {
    const { botBrowser } = await chrome.storage.local.get("botBrowser");
    if (botBrowser !== undefined && !Array.isArray(botBrowser))
      await removeLocal("botBrowser");
  }

  function start(): void {
    if (loop) return;
    const token = {};
    loop = token;
    const awake = setInterval(
      () => void chrome.runtime.getPlatformInfo(),
      AWAKE_EVERY_MS,
    );
    void run(token)
      .catch((error) =>
        console.error("Recorder: a Bot's browser tasks stopped", error),
      )
      .finally(() => {
        clearInterval(awake);
        if (loop === token) loop = null;
      });
  }

  function halt(): void {
    loop = null;
    polling?.abort();
    polling = null;
  }

  /** Polls while connected and the floor lets it, one task at a time. */
  async function run(token: object): Promise<void> {
    let failures = 0;
    let quick = 0;
    while (loop === token) {
      const connection = await currentConnection();
      if (!connection) return;
      const after = (await readSession("botPollAfter")) ?? 0;
      if (Date.now() < after) return; // the alarm starts it again once the wait is over
      // Below the security floor nothing is asked of OpenBot: the alarm looks again, and Update and restart lifts it.
      if (await deps.held()) return;
      const started = Date.now();
      const abort = new AbortController();
      polling = abort;
      const cut = setTimeout(() => abort.abort(), POLL_CUT_MS);
      let task: RecorderBrowserTask | undefined;
      try {
        task =
          (await takeRecorderBrowserTask(
            organizationOf(connection),
            { wait: WAIT_SECONDS, consented: await allowed(connection) },
            { target: connection, signal: abort.signal },
          )) ?? undefined;
        failures = 0;
      } catch (error) {
        if (loop !== token) return;
        if (error instanceof OpenBotError && error.signedOut) {
          await deps.connectionLost({
            kind: "signed-out",
            reason: error.body?.reason ?? "revoked",
            connection,
          });
          return;
        }
        if (error instanceof OpenBotError && error.status === 404) {
          // An OpenBot from before browser tasks: ask again much later, woken by the alarm.
          await later(OLDER_OPENBOT_MS);
          return;
        }
        failures += 1;
        await sleep(Math.min(BACKOFF_MAX_MS, 1_000 * 2 ** failures));
        continue;
      } finally {
        clearTimeout(cut);
        if (polling === abort) polling = null;
      }
      if (!task) {
        // An OpenBot that answers at once instead of holding the poll is asked less and less often.
        if (Date.now() - started < 2_000) {
          quick += 1;
          await sleep(Math.min(BACKOFF_MAX_MS, 1_000 * 2 ** quick));
        } else quick = 0;
        continue;
      }
      quick = 0;
      if (loop !== token) return;
      await handle(task, connection);
    }
  }

  /** Nothing is polled before `ms` from now; the alarm wakes the worker then. */
  async function later(ms: number): Promise<void> {
    const when = Date.now() + ms;
    await writeSession("botPollAfter", when);
    await chrome.alarms.create(BOT_BROWSER_ALARM, {
      when,
      periodInMinutes: 0.5,
    });
  }

  /** The alarm exists exactly while this browser is connected. */
  async function schedule(): Promise<void> {
    if (!(await currentConnection())) {
      await chrome.alarms.clear(BOT_BROWSER_ALARM);
      return;
    }
    if (!(await chrome.alarms.get(BOT_BROWSER_ALARM)))
      await chrome.alarms.create(BOT_BROWSER_ALARM, { periodInMinutes: 0.5 });
    start();
  }

  /** Answers a task, unless its connection ended meanwhile: then its OpenBot gets nothing more. */
  async function finish(
    connection: ConnectionRecord,
    task: RecorderBrowserTask,
    result: RecorderBrowserTaskResult,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!(await isCurrent(connection))) return;
      try {
        await finishRecorderBrowserTask(
          organizationOf(connection),
          task.id,
          result,
          {
            target: connection,
            // The task's own id: an answer sent again after a lost reply is the same answer.
            headers: { "Idempotency-Key": task.id },
          },
        );
        return;
      } catch (error) {
        // Given up, or answered already: nothing to send.
        if (
          error instanceof OpenBotError &&
          error.status < 500 &&
          error.status !== 429
        )
          return;
        await sleep(1_000 * (attempt + 1));
      }
    }
  }

  async function handle(
    task: RecorderBrowserTask,
    connection: ConnectionRecord,
  ): Promise<void> {
    const failed = (error: string): RecorderBrowserTaskResult => ({
      outcome: "failed",
      error: clipError(error),
    });
    const refusal = refuseTask(task, connection.openbotUrl);
    if (refusal) return finish(connection, task, failed(refusal));
    const session = await sessionFor({
      sessionId: task.sessionId,
      botName: task.botName,
      openbotUrl: connection.openbotUrl,
    });
    if (sessionStopped(session))
      return finish(connection, task, { outcome: "stopped" });
    if (!(await allowed(connection))) {
      const declinedLately =
        session.declinedAt !== undefined &&
        Date.now() - session.declinedAt < DECLINED_FOR_MS;
      const yes = declinedLately ? false : await askConsent(task, connection);
      // The question ended with its connection: nobody declined it.
      if (!(await isCurrent(connection))) return;
      if (!yes) {
        await changeSession(session, (stored) => {
          stored.declinedAt = Date.now();
        });
        return finish(connection, task, { outcome: "declined" });
      }
    }
    try {
      const page = await perform(task, session, connection);
      // Stop pressed while it ran: the page it got is not handed over.
      const now = await readSessionById(session.sessionId);
      if (now && sessionStopped(now))
        return finish(connection, task, { outcome: "stopped" });
      return finish(connection, task, { outcome: "done", page });
    } catch (error) {
      if (error instanceof TaskRefused)
        return finish(connection, task, failed(error.message));
      const said = error instanceof Error ? error.message : String(error);
      return finish(
        connection,
        task,
        failed(`The browser couldn't do that: ${said}`),
      );
    }
  }

  async function perform(
    task: RecorderBrowserTask,
    session: BotSession,
    connection: ConnectionRecord,
  ) {
    const checkConnected = async () => {
      if (!(await isCurrent(connection)))
        throw new TaskRefused(CONNECTION_ENDED);
    };
    const checkSite = (url: string | undefined) => {
      if (isOpenBotItself(url, connection.openbotUrl))
        throw new TaskRefused(REFUSED.openbot);
      if (!onSite(url, task.site)) {
        const at = url ? new URL(url).hostname : "another page";
        throw new TaskRefused(REFUSED.otherSite(at, task.site));
      }
    };
    if (task.action === "open") {
      await checkConnected();
      const tabId = await openTab(task.url as string, session);
      await checkConnected();
      const tab = await chrome.tabs.get(tabId);
      // A page that moved to another site (a sign-in page, say) is not read: that site was not approved.
      checkSite(tab.url);
      await markTab(tabId, session.botName);
      return readPage(tabId);
    }
    const tab = await sessionTab(task, session);
    const tabId = tab.id as number;
    checkSite(tab.url);
    await checkConnected();
    await markTab(tabId, session.botName);
    if (task.action === "click") {
      if (!task.ref) throw new TaskRefused(REFUSED.missing);
      await click(tabId, task.ref, task.expectName);
    } else if (task.action === "type") {
      if (!task.ref) throw new TaskRefused(REFUSED.missing);
      if (task.text === undefined) throw new TaskRefused(REFUSED.noText);
      await type(tabId, task.ref, task.text, {
        ...(task.expectName !== undefined
          ? { expectName: task.expectName }
          : {}),
        ...(task.submit ? { submit: true } : {}),
      });
    }
    await checkConnected();
    const after = await chrome.tabs.get(tabId);
    checkSite(after.url);
    await markTab(tabId, session.botName);
    return readPage(tabId);
  }

  /** Opens the Recorder's own consent page and waits for the person: Allow, Don't allow, closing it, or the task's
   * time running out, or its connection ending. The switch turned on anywhere (the popup, the options page) counts as
   * Allow. */
  async function askConsent(
    task: RecorderBrowserTask,
    connection: ConnectionRecord,
  ): Promise<boolean> {
    const ask: BotConsentAsk = {
      taskId: task.id,
      botName: task.botName || "A Bot",
      openbotUrl: connection.openbotUrl,
      connection: connectionKey(connection),
      site: task.site,
      askedAt: Date.now(),
    };
    await writeSession("botConsent", ask);
    const url = chrome.runtime.getURL("allow.html");
    try {
      const open =
        consentTab !== undefined
          ? await chrome.tabs.get(consentTab).catch(() => null)
          : null;
      if (open?.id !== undefined) {
        await chrome.tabs.update(open.id, { url, active: true });
      } else {
        consentTab = (await chrome.tabs.create({ url, active: true })).id;
      }
    } catch {
      return false;
    }
    // Ended while its page opened: nobody is asked for it any more.
    if (!(await isCurrent(connection))) return false;
    const wait = Math.max(5_000, task.expiresAt - Date.now() - 2_000);
    const answer = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), wait);
      waiting.set(task.id, (yes) => {
        clearTimeout(timer);
        resolve(yes);
      });
    });
    waiting.delete(task.id);
    const stored = await readSession("botConsent");
    if (stored?.taskId === task.id && stored.connection === ask.connection)
      await removeSession("botConsent");
    return answer;
  }

  async function unmark(sessions: BotSession[]): Promise<void> {
    for (const session of sessions)
      for (const tabId of session.tabIds) await unmarkTab(tabId);
  }

  // Registered synchronously, as every listener of the service worker is (background/index.ts).
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === BOT_BROWSER_ALARM) void schedule();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && "connection" in changes) {
      halt();
      // Its question ends unanswered, and the page that shows it closes.
      if (waiting.size > 0 && consentTab !== undefined)
        void chrome.tabs.remove(consentTab).catch(() => undefined);
      for (const [, resolve] of waiting) resolve(false);
      void removeSession("botConsent");
      void clearSessions().then(unmark);
      void removeSession("botPollAfter").then(schedule);
    }
    if (area === "local" && "botBrowser" in changes)
      void currentConnection().then(async (connection) => {
        if (connection && (await allowed(connection)))
          for (const [, resolve] of waiting) resolve(true);
      });
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === consentTab) {
      consentTab = undefined;
      for (const [, resolve] of waiting) resolve(false);
    }
    void forgetTab(tabId);
  });
  // Every page a Bot's tab loads carries the mark.
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status !== "complete") return;
    void sessionOfTab(tabId).then((session) => {
      if (session && !sessionStopped(session))
        void markTab(tabId, session.botName);
    });
  });
  chrome.permissions.onAdded.addListener((granted) => {
    if (!granted.permissions?.includes("tabGroups")) return;
    void readSession("botSessions").then((all) =>
      nameGroups(Object.values(all ?? {})),
    );
  });
  void removeOldConsent().catch((error) =>
    console.error("Recorder: removing an old consent failed", error),
  );
  void schedule();

  async function stop(sessionId?: string): Promise<void> {
    await unmark(await stopSessions(sessionId));
  }

  return {
    async markStopped(tabId) {
      const session = await sessionOfTab(tabId);
      if (session) await stop(session.sessionId);
      else await unmarkTab(tabId);
    },
    async page(message) {
      switch (message.type) {
        case "page.browser": {
          const connection = await currentConnection();
          return {
            ok: true,
            browser: {
              connection: connection && connectionKey(connection),
              openbot: connection?.openbotUrl ?? null,
              allowed: connection !== null && (await allowed(connection)),
              sessions: await activeSessions(),
            },
          };
        }
        case "page.browser.allow": {
          const connection = await stillConnected(message.connection);
          if (!connection) return { ok: false, error: CONNECTION_ENDED };
          await setAllowed(connection, message.on);
          if (!message.on) await stop();
          return { ok: true };
        }
        case "page.browser.stop":
          await stop(message.sessionId);
          return { ok: true };
        case "page.browser.consent.pending": {
          const ask = await readSession("botConsent");
          return {
            ok: true,
            consent:
              ask && (await stillConnected(ask.connection))
                ? {
                    taskId: ask.taskId,
                    connection: ask.connection,
                    botName: ask.botName,
                    openbot: ask.openbotUrl,
                    site: ask.site,
                  }
                : null,
          };
        }
        case "page.browser.consent": {
          const connection = await stillConnected(message.connection);
          if (!connection) return { ok: false, error: CONNECTION_ENDED };
          if (message.allow) await setAllowed(connection, true);
          waiting.get(message.taskId)?.(message.allow);
          return { ok: true };
        }
        default:
          return { ok: false, error: "Unknown request." };
      }
    },
  };
}
