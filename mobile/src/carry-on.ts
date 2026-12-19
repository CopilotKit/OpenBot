/**
 * Carrying on with the task an app card interrupted, once the app is ready, without the person typing their question
 * again: the web app's carry-on (app/src/lib/copilot/carry-on.ts and carry-on-group.ts), kept to the same rules.
 *
 * STARTED BY THE SERVER, NOTHING IN THE PERSON'S NAME (David, 2026-12-08). What carries the task on is the next turn,
 * which the server starts (carryOnConversation), telling the Bot in that turn's own message, never stored, that the apps
 * are ready. The conversation adds nothing: the card already says so, and the Bot's words follow it, as Claude goes on
 * after a connect from its card. It used to be a message as the person ("Notion is ready now. Please carry on."), which
 * a person who typed nothing read as theirs (Jerel, dogfooding, 8 Dec). A server released before carryOnConversation
 * still gets that message.
 *
 * ONCE, AND ONLY WHILE NOTHING ELSE HAS HAPPENED. A card joins only while it is the latest thing in its conversation:
 * nothing said or on its way since, and the Bot not working. A person who moved on is not dragged back to an older task.
 * Each card carries on once, by its step's id, kept for as long as the app runs; after that, the message it sent is
 * what keeps it from being the latest thing.
 *
 * TOGETHER, WHEN A BOT ASKED FOR SEVERAL. The cards that are the latest thing carry on as one set: one message naming
 * every app, once the last of them is ready.
 *
 * SEEN, OR OFFERED. Cards that watched an app go from blocked to ready carry on by themselves. Cards drawn already
 * ready (an admin approved overnight) offer Continue and leave it to the person.
 */
import { carryOnMessage } from "./app-access";

/**
 * The server carrying the Bot on itself (carryOnConversation), with nothing sent as the person: the apps that are ready
 * and the steps their cards were drawn for. True when it did; false when those cards were carried on already. It throws
 * where the server can't (one before carryOnConversation), and the message is sent as before.
 */
export type Resume = (apps: string[], stepIds: string[]) => Promise<boolean>;

export type CarryOnMember = {
  /** The step the card was drawn for: what "only once" is counted against. */
  stepId: string;
  app: string;
  ready: boolean | null;
  sawBlocked: boolean;
  blockedWhenAsked: boolean;
};

/** The steps whose cards have carried on, for as long as the app runs. */
const carried = new Set<string>();
/** The steps whose cards saw their app out of reach: kept for the trip to an app's own screen and back. */
const seenBlocked = new Set<string>();

export function hasCarriedOn(stepId: string): boolean {
  return carried.has(stepId);
}

export function noteBlocked(stepId: string): void {
  seenBlocked.add(stepId);
}

export function wasSeenBlocked(stepId: string): boolean {
  return seenBlocked.has(stepId);
}

function markCarriedOn(stepId: string): boolean {
  if (carried.has(stepId)) return false;
  carried.add(stepId);
  return true;
}

function sameMember(a: CarryOnMember, b: CarryOnMember): boolean {
  return (
    a.stepId === b.stepId &&
    a.app === b.app &&
    a.ready === b.ready &&
    a.sawBlocked === b.sawBlocked &&
    a.blockedWhenAsked === b.blockedWhenAsked
  );
}

/** The cards of one conversation that are its latest thing, and the message they carry on with. */
export class CarryOnGroup {
  private readonly members = new Map<string, CarryOnMember>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private ask: ((text: string) => void) | null = null;
  private resume: Resume | null = null;
  private checking = false;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  snapshot = (): number => this.version;

  /** How a message is sent as the person in this conversation. */
  setAsk(ask: ((text: string) => void) | null): void {
    this.ask = ask;
  }

  /** How the server carries the Bot on, with nothing sent as the person: see {@link Resume}. */
  setResume(resume: Resume | null): void {
    this.resume = resume;
  }

  set(key: string, member: CarryOnMember | null): void {
    const known = this.members.get(key);
    if (member === null) {
      if (!known) return;
      this.members.delete(key);
    } else {
      if (known && sameMember(known, member)) return;
      this.members.set(key, member);
    }
    this.changed();
    // Once every card that joined has said where it stands, in one go.
    if (this.checking) return;
    this.checking = true;
    queueMicrotask(() => {
      this.checking = false;
      if (this.state().auto) this.carryOn();
    });
  }

  /** Whether this card offers Continue: the last of the ready ones, where they don't carry on by themselves. */
  offers(key: string): boolean {
    const { auto, offerOn } = this.state();
    return !auto && offerOn === key;
  }

  carryOn(): void {
    const ask = this.ask;
    if (!ask) return;
    const { ready, waitedOn } = this.state();
    const carried = waitedOn
      .filter(([, member]) => markCarriedOn(member.stepId))
      .map(([, member]) => member);
    // A ready card the Bot was not waiting on is settled too, so it is never offered on its own.
    for (const [, member] of ready) markCarriedOn(member.stepId);
    this.changed();
    if (carried.length === 0) return;
    const apps = carried.map((member) => member.app);
    const resume = this.resume;
    if (!resume) {
      ask(carryOnMessage(...apps));
      return;
    }
    // Refused (a server before carryOnConversation): as before. Answered false, it was carried on already elsewhere.
    void resume(
      apps,
      carried.map((member) => member.stepId),
    ).catch(() => ask(carryOnMessage(...apps)));
  }

  private state() {
    const open = [...this.members].filter(
      ([, member]) => !hasCarriedOn(member.stepId),
    );
    const ready = open.filter(([, member]) => member.ready === true);
    const waiting = open.length - ready.length;
    // The apps the Bot stopped for, ready now: what the message names.
    const waitedOn = ready.filter(
      ([, member]) => member.blockedWhenAsked || member.sawBlocked,
    );
    const auto =
      waiting === 0 &&
      waitedOn.length > 0 &&
      ready.some(([, member]) => member.sawBlocked);
    return { ready, waitedOn, auto, offerOn: waitedOn.at(-1)?.[0] ?? null };
  }

  private changed(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}
