// The conversations whose Bot uses this browser: the tabs the Recorder opened for each, their tab group, the mark on
// their pages, and Stop. Kept in storage.session (memory only, gone with the browser), so a service worker Chrome
// stopped and started again still knows them.
import type { BotBrowserSession } from "../../protocol/messages";
import {
  type BotSession,
  readSession,
  writeSession,
} from "../../shared/storage";
import { STOPPED_FOR_MS } from "./rules";

/** Every read-then-write of the sessions runs one at a time, so a tab closing while a task opens one loses nothing. */
let queue: Promise<unknown> = Promise.resolve();
function serially<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

async function readAll(now = Date.now()): Promise<Record<string, BotSession>> {
  const all = (await readSession("botSessions")) ?? {};
  // A stopped session is forgotten once its tasks are no longer answered stopped.
  for (const [id, session] of Object.entries(all))
    if (
      session.stoppedAt !== undefined &&
      now - session.stoppedAt > STOPPED_FOR_MS
    )
      delete all[id];
  return all;
}

export function sessionStopped(session: BotSession, now = Date.now()): boolean {
  return (
    session.stoppedAt !== undefined && now - session.stoppedAt <= STOPPED_FOR_MS
  );
}

/** The session for a task, made the first time a conversation's Bot asks. A stopped one stays stopped. */
export function sessionFor(task: {
  sessionId: string;
  botName: string;
  openbotUrl: string;
}): Promise<BotSession> {
  return serially(async () => {
    const all = await readAll();
    const found = all[task.sessionId];
    if (found && found.openbotUrl === task.openbotUrl) {
      if (found.botName !== task.botName && task.botName) {
        found.botName = task.botName;
        await writeSession("botSessions", all);
      }
      return found;
    }
    const made: BotSession = {
      sessionId: task.sessionId,
      botName: task.botName || "A Bot",
      openbotUrl: task.openbotUrl,
      tabIds: [],
    };
    all[task.sessionId] = made;
    await writeSession("botSessions", all);
    return made;
  });
}

export function readSessionById(
  sessionId: string,
): Promise<BotSession | undefined> {
  return serially(async () => (await readAll())[sessionId]);
}

/** Changes one session in place; answers it as it is after, or undefined when there is none. A conversation of another
 * OpenBot under the same id is not it: each OpenBot chooses its own ids. */
export function changeSession(
  { sessionId, openbotUrl }: Pick<BotSession, "sessionId" | "openbotUrl">,
  change: (session: BotSession) => void,
): Promise<BotSession | undefined> {
  return serially(async () => {
    const all = await readAll();
    const session = all[sessionId];
    if (session?.openbotUrl !== openbotUrl) return undefined;
    change(session);
    await writeSession("botSessions", all);
    return session;
  });
}

/** The session a tab belongs to, if a Bot's session opened it. */
export function sessionOfTab(tabId: number): Promise<BotSession | undefined> {
  return serially(async () =>
    Object.values(await readAll()).find((session) =>
      session.tabIds.includes(tabId),
    ),
  );
}

/** A closed tab leaves its session. A session whose last tab closed is stopped: closing the group ends it. Answers the
 * sessions that stopped so. */
export function forgetTab(
  tabId: number,
  now = Date.now(),
): Promise<BotSession[]> {
  return serially(async () => {
    const all = await readAll(now);
    const ended: BotSession[] = [];
    let changed = false;
    for (const session of Object.values(all)) {
      if (!session.tabIds.includes(tabId)) continue;
      session.tabIds = session.tabIds.filter((id) => id !== tabId);
      changed = true;
      if (session.tabIds.length === 0 && !sessionStopped(session, now)) {
        session.stoppedAt = now;
        ended.push(session);
      }
    }
    if (changed) await writeSession("botSessions", all);
    return ended;
  });
}

/** Stops one session, or every session when `sessionId` is absent; answers the ones it stopped. */
export function stopSessions(
  sessionId?: string,
  now = Date.now(),
): Promise<BotSession[]> {
  return serially(async () => {
    const all = await readAll(now);
    const stopped: BotSession[] = [];
    for (const session of Object.values(all)) {
      if (sessionId !== undefined && session.sessionId !== sessionId) continue;
      if (sessionStopped(session, now)) continue;
      session.stoppedAt = now;
      stopped.push(session);
    }
    if (stopped.length > 0) await writeSession("botSessions", all);
    return stopped;
  });
}

/** Forgets every session: the connection they came from ended. Answers them, so their marks can go. */
export function clearSessions(): Promise<BotSession[]> {
  return serially(async () => {
    const all = await readAll();
    await writeSession("botSessions", {});
    return Object.values(all);
  });
}

/** The Bots using this browser now: sessions not stopped, with a tab open. */
export async function activeSessions(): Promise<BotBrowserSession[]> {
  const all = await serially(() => readAll());
  return Object.values(all)
    .filter((session) => !sessionStopped(session) && session.tabIds.length > 0)
    .map((session) => ({
      sessionId: session.sessionId,
      botName: session.botName,
      tabs: session.tabIds.length,
    }));
}
