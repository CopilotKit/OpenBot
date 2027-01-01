import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  getBoundaries,
  replayBoundaries,
} from "@/lib/api/generated/boundaries/boundaries";
import {
  getComputer,
  getComputerRetention,
  getWorkspaceSnapshots,
  listComputers,
} from "@/lib/api/generated/computers/computers";
import type {
  Boundaries,
  BoundariesDraft,
  ComputerActivity,
  ComputerRestore,
  ComputerRetention,
  WorkspaceSnapshot,
  WorkspaceSnapshots,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";

/** A computer's saved copies, its latest restore, and whether the caller may restore it. */
export type ComputerSnapshots = WorkspaceSnapshots;
export type ComputerSnapshot = WorkspaceSnapshot;
export type ComputerRestoreRun = ComputerRestore;

/**
 * One computer as Admin sees it: a person's, or an isolated Bot's.
 *
 * On a deployment with one shared computer, each entry is one person's seat on one Bot there, and
 * names both.
 */
export type ComputerProfile = {
  /** Whose computer, as `person:<id>` or `bot:<id>`. What the stop, reset and update calls name. */
  computer: string;
  kind: "person" | "bot";
  personId?: string;
  /** The person's name and address, where the deployment knows them. */
  person?: { name: string | null; email: string };
  /** The isolated Bot, or the Bot of one seat on the shared computer. */
  botId?: string;
  running: boolean;
  startedAt: string | null;
  /** Absent when the provider does not report egress at all, which is not the same as none. */
  egress?: string | null;
  /** True when it runs an older image than a new computer would. Absent where that cannot be told. */
  updateAvailable?: boolean;
  /** Whether it is in use now, and by what. Absent from a server that doesn't say. */
  activity?: ComputerActivity;
};

/** One computer per person (and per isolated Bot), or one computer every person's Bots share. */
export type ComputerIsolation = "per-person" | "shared";

/** What the list endpoint answers: the computers, and how they are separated. */
export type ComputerFleet = {
  computers: ComputerProfile[];
  isolation?: ComputerIsolation;
};

/**
 * Whether the boundary acts on its verdict.
 *
 * `dry-run` records what it would have refused without refusing it, which is how a policy is tried
 * out before it stops a Bot mid-task.
 */
export type PolicyMode = "dry-run" | "enforce";

/**
 * The rules a Bot's actions are judged against, as the API answers them: every rule in `rules`, in
 * the admin's order, each decided in Cedar or, until OpenBot can move it, in CEL. The CEL lists
 * beside them are the deprecated view older apps read; these screens read `rules`.
 */
export type ActionPolicy = Boundaries;

/** Boundaries to test against recent actions, as a save would take them. */
export type ActionPolicyDraft = BoundariesDraft;

/** How a rule is shown: its name, and what it stops. */
export type RuleLabel = { name: string; description: string };

/**
 * Where one Bot's computer is in its life, as the server's provider reports it.
 *
 * `absent` is a computer that is not running: never started, or put to sleep after a quiet spell.
 * Either way it starts on the Bot's next computer action, so it is not a fault. `starting` is on its
 * way up. `unreachable` is the only one that is something wrong.
 */
export type ComputerState =
  | "absent"
  | "starting"
  | "ready"
  | "unreachable"
  | "failed";

export type ComputerStatus = {
  botId: string;
  /**
   * One of `ComputerState`, or a state a newer server sends that this app doesn't know: the screen
   * then neither starts the computer nor calls it asleep, and waits for a frame.
   */
  state: string;
  /**
   * Set when `state` is `unreachable`, written for an admin, so not shown on a screen anybody can open. When `state` is
   * `failed`, why it can't start, written for the person looking at it.
   */
  reason?: string;
  /** Set when `state` is `failed`: why, as a code (`crash_loop`, `not_writable`, ...). One this app doesn't know is `start_failed`. */
  reasonCode?: string;
  /** Set when `state` is `failed`: whether starting it again may work, which is when the screen offers Try again. */
  recoverable?: boolean;
  /** Whether it is in use now, and by what. Absent from a server older than it: then nothing is said about it. */
  activity?: ComputerActivity;
  /**
   * Whether this person may pause the Bot's use of it (`pauseComputer`): their own computer, not an
   * isolated Bot's that everyone shares. Absent from a server that can't pause: then nothing offers it.
   */
  pausable?: boolean;
  /** True while this person has paused the Bot's use of it, until `resumeComputer`. */
  paused?: boolean;
};

/**
 * A computer's activity (`ComputerStatus.activity`) as one of the four states this app knows: `idle`, `working` (a
 * Bot's run is taking steps on it), `waiting` (a Bot asked the person to take over) or `held` (a person holds
 * control). One this app doesn't know reads as `working`, as the API says.
 */
export function activityState(
  activity: ComputerActivity,
): "idle" | "working" | "waiting" | "held" {
  const { state } = activity;
  return state === "idle" || state === "waiting" || state === "held"
    ? state
    : "working";
}

/** A computer that tried to start and can't: why, and whether starting it again may work. */
export type ComputerFailure = {
  reason?: string;
  reasonCode?: string;
  recoverable: boolean;
};

export const computerKeys = {
  all: ["computers"] as const,
  fleet: () => ["computers", "fleet"] as const,
  /** One search of the computers (or one Bot's), a page at a time: under `fleet`, so what refreshes it refreshes this. */
  fleetPages: ({ search = "", botId }: ComputerFleetFilter) =>
    ["computers", "fleet", { search, botId: botId ?? null }] as const,
  policy: () => ["computers", "policy"] as const,
  dryRun: (candidate: ActionPolicyDraft) =>
    ["computers", "policy", "dry-run", candidate] as const,
  status: (botId: string) => ["computers", "status", botId] as const,
  /** `computer` absent is the caller's own computer for this Bot; an admin may name another. */
  snapshots: (botId: string, computer?: string) =>
    ["computers", "snapshots", botId, { computer: computer ?? null }] as const,
  /** When the computer this Bot runs on is removed for going unused, and when it last was. */
  retention: (botId: string, computer?: string) =>
    ["computers", "retention", botId, { computer: computer ?? null }] as const,
};

/** How often a running restore is read again, until it is done or failed. */
export const RESTORE_POLL_MS = 5_000;

/**
 * The saved copies of the computer this Bot runs on, newest first, and its latest restore.
 *
 * Read again every few seconds while a restore of it runs, so the screen sees it end without being
 * asked. Reading it never starts the computer. A refusal (not an admin, no such Bot) is not retried:
 * it is the answer, and the screen draws nothing for it.
 */
export function workspaceSnapshotsQueryOptions(
  botId: string,
  computer?: string,
) {
  return queryOptions({
    queryKey: computerKeys.snapshots(botId, computer),
    queryFn: ({ signal }): Promise<ComputerSnapshots> =>
      getWorkspaceSnapshots(
        organizationId(),
        botId,
        computer ? { computer } : undefined,
        { signal, fallback: "Couldn't load this computer's saved copies." },
      ),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.restore?.state === "running" ? RESTORE_POLL_MS : false,
  });
}

/**
 * When OpenBot removes the computer this Bot runs on because no Bot has used it, and when it last
 * did. `removeUnusedAfterDays` null is an OpenBot that never removes them.
 *
 * Reading it never starts the computer. A refusal is not retried: it is the answer, and the screen
 * draws nothing for it.
 */
export function computerRetentionQueryOptions(
  botId: string,
  computer?: string,
) {
  return queryOptions({
    queryKey: computerKeys.retention(botId, computer),
    queryFn: ({ signal }): Promise<ComputerRetention> =>
      getComputerRetention(
        organizationId(),
        botId,
        computer ? { computer } : undefined,
        {
          signal,
          fallback: "Couldn't check when this computer's files are removed.",
        },
      ),
    retry: false,
  });
}

/**
 * One Bot's computer's state, read without waking it.
 *
 * The status route reads the provider's own record of the computer and never dials it, which is what
 * makes it safe to poll while somebody is watching a computer start: asking for a screenshot instead
 * went through the path that resumes a sleeping computer, so looking was enough to start it.
 */
export function computerStatusQueryOptions(botId: string) {
  return queryOptions({
    queryKey: computerKeys.status(botId),
    queryFn: ({ signal }): Promise<ComputerStatus> =>
      getComputer(organizationId(), botId, {
        signal,
        fallback: "Couldn't check the computer.",
      }),
  });
}

/** One page of the organization's computers, how they are separated, and where the next page starts. */
export type ComputerFleetPage = ComputerFleet & { nextCursor: string | null };

/** Which of the organization's computers a list asks for: those a search matches, or one Bot's. */
export type ComputerFleetFilter = { search?: string; botId?: string };

/**
 * The organization's computers, a page at a time (the API's 50), in the list's own order: whose
 * computer it is, then by Bot. With a search, only those whose person (name or address), Bot or
 * computer holds it; with a Bot, only that Bot's. Both are the server's, so a computer past the
 * first page is found, and a Bot's own page reads its computers without reading everybody's.
 *
 * Under `fleet`, so what a stop, reset or update refreshes is every page already read.
 */
export function computerFleetPagesQueryOptions({
  search = "",
  botId,
}: ComputerFleetFilter = {}) {
  return infiniteQueryOptions({
    queryKey: computerKeys.fleetPages({ search, botId }),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<ComputerFleetPage> => {
      const page = await listComputers(
        organizationId(),
        {
          ...(search ? { search } : {}),
          ...(botId ? { botId } : {}),
          ...(pageParam ? { cursor: pageParam as string } : {}),
        },
        { signal, fallback: "The computers could not be listed." },
      );
      return {
        computers: page.computers,
        ...(page.isolation ? { isolation: page.isolation } : {}),
        nextCursor: page.nextCursor,
      };
    },
    getNextPageParam: (page: ComputerFleetPage) => page.nextCursor ?? undefined,
  });
}

export function actionPolicyQueryOptions() {
  return queryOptions({
    queryKey: computerKeys.policy(),
    queryFn: ({ signal }): Promise<ActionPolicy> =>
      getBoundaries(organizationId(), {
        signal,
        fallback: "The boundary could not be read.",
      }),
  });
}

/** One recorded action a candidate policy would decide differently than what happened. */
export type DryRunChange = {
  id: string;
  createdAt: string;
  /** A Bot's computer action, or a call to a tool on an app. */
  kind: "computer" | "app";
  /** The computer's tool (`computer_click`), or the app's tool as `<app>/<tool>`. */
  action: string;
  bot: string;
  page: string;
  element: { role: string; name: string } | null;
  command: string | null;
  file: string | null;
  /** What started the run: a person, a routine, a handoff. */
  initiator: { kind: string; id: string };
  was: "allowed" | "refused";
  would: "allowed" | "refused";
  rule: string | null;
  reason: string;
};

export type DryRunReport = {
  scanned: number;
  wouldRefuse: number;
  wouldAllow: number;
  unchanged: number;
  /** Capped by the server; the counts cover everything scanned. */
  changes: DryRunChange[];
};

/**
 * What would this policy have decided, about recent recorded actions: a Bot's computer actions and
 * its app calls alike?
 *
 * It writes nothing, not the policy and no audit row. A rule that can't be evaluated is refused with
 * the server's sentence saying why, and nothing is replayed.
 */
export async function dryRunActionPolicy(
  candidate: ActionPolicyDraft,
  signal?: AbortSignal,
): Promise<DryRunReport> {
  // A test writes nothing, but it is a POST to the API, so it carries a key of its own.
  return replayBoundaries(
    organizationId(),
    { boundaries: candidate },
    { "Idempotency-Key": idempotencyKey() },
    { signal, fallback: "The rule could not be tested against history." },
  );
}

/**
 * The dry-run of one candidate, as a query, so a screen can run it as a rule is typed.
 *
 * Keyed by the candidate itself: the answer is about those rules and nothing else, and typing back to
 * a rule already tried answers from the cache. A rule that doesn't compile is an answer, not a fault,
 * so it is not retried.
 */
export function policyDryRunQueryOptions(candidate: ActionPolicyDraft) {
  return queryOptions({
    queryKey: computerKeys.dryRun(candidate),
    queryFn: ({ signal }): Promise<DryRunReport> =>
      dryRunActionPolicy(candidate, signal),
    retry: false,
  });
}
