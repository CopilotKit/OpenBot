/**
 * Reading what a person's other Bots found: the tool any Bot may call, and the shape of its answer.
 *
 * ANY BOT, OVER AG-UI. A built-in Bot and a Bot somebody connected are offered it alike, and it is
 * answered by OpenBot for both. It reads only for the person the run is working for, and only the
 * Bots the asking Bot has been given to ask (its "Bots it can ask"), read on every call, so a Bot
 * taken off that list is refused at the next call.
 *
 * WHAT A FINDING IS. For each Bot: its open items, as the app lists them (`CheckInItem` in the API,
 * with the Bot's name beside its id), how its last proactive run ended and when, and its last few
 * routine results. Nothing another person has, and nothing the person already dealt with.
 *
 * NAMED IN OPENBOT'S OWN NAMESPACE, `openbot_`, as every tool OpenBot adds now is
 * (tests/own-tool-namespace.test.ts).
 */
export const READ_BOT_FINDINGS_TOOL = "openbot_read_bot_findings";

/** How much one call reads, so an answer stays small enough for a model to use. */
export const BOT_FINDINGS_LIMITS = {
  /** Bots read in one call. */
  bots: 20,
  /** Open items per Bot, newest first. */
  items: 20,
  /** Routine results per Bot, newest first. */
  routines: 5,
} as const;

/** One open item a Bot raised for the person: `CheckInItem`, with the Bot's name beside its id. */
export type FoundItem = {
  id: string;
  botId: string;
  botName: string;
  checkInId: string;
  title: string;
  detail: string;
  sourceApp: string | null;
  sourceRef: string | null;
  sourceLink: string | null;
  status: string;
  pingId: string | null;
  deliveredAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
};

/** How a Bot's last proactive run that reached its end ended, and when it started. */
export type LastProactiveRun = {
  outcome: "quiet" | "raised" | "failed";
  at: string;
  itemsRaised: number;
};

/** One of a Bot's recent routine runs for the person. */
export type RoutineResult = {
  /** The routine, by the name the person knows it by. */
  routine: string;
  /** How the run ended: succeeded, failed, skipped, waiting, or running. */
  outcome: string;
  at: string;
  /** What it said, cut short, or why it didn't finish. Null when there is nothing to say. */
  summary: string | null;
};

/** What one Bot found for the person. */
export type BotFinding = {
  bot: { id: string; name: string };
  openItems: FoundItem[];
  lastProactive: LastProactiveRun | null;
  recentRoutines: RoutineResult[];
};

/** The tool's answer. `refused` names each Bot the call asked for and could not read, and why. */
export type BotFindings = {
  findings: BotFinding[];
  refused?: { bot: string; why: string }[];
};
