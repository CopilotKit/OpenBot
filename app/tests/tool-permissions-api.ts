import { HttpResponse, http } from "msw";
import {
  ApplyOrganizationToolPermissionsBody,
  ApplyOrganizationToolPermissionsResponse,
  ApplyToolPermissionsBody,
  ApplyToolPermissionsResponse,
  ReviewOrganizationToolPermissionsBody,
  ReviewOrganizationToolPermissionsResponse,
  ReviewToolPermissionsBody,
  ReviewToolPermissionsResponse,
} from "@/lib/api/generated/approval-rules/approval-rules.zod";
import type {
  ToolPermissionsResult,
  ToolPermissionsReview,
  ToolPermissionsReviewRow,
} from "@/lib/api/generated/model";
import { actionGroupOf, type TodayServer } from "./apps-api";

/**
 * The server's review and save of many of one app's action permissions for everybody
 * (reviewOrganizationToolPermissions, applyOrganizationToolPermissions), as MSW handlers that behave
 * as the server does: the review works out every action from the app's whole catalog and writes
 * nothing; the save works the review out again, refuses with REVIEW_OUTDATED when its token no longer
 * matches, saves read-only and the levels all at once, and answers the same thing again for the same
 * Idempotency-Key. Every request body and every answer is checked against the generated schema, so a
 * fake that drifts from the contract fails here.
 */

/** What the server keeps for one app: the app itself (read-only on it) and the levels set for everybody. */
export type ToolPermissionsServer = {
  app: TodayServer & {
    organizationReadOnly: boolean;
    /** Set, the server keeps kinds turned off; left out, one from before them. */
    organizationBlockedGroups?: string[];
  };
  /** The levels an admin set for everybody, by action name. Anything missing is members_choose. */
  levels: Record<string, string>;
  /** The signed-in person's own levels, by action name. Anything missing is needs_approval. */
  mine: Record<string, string>;
  /** When set, the review answers this instead, once per entry: the catalog couldn't be read. */
  catalogUnavailable: number;
  /** Every request these handlers answered, in order. */
  sent: {
    op: "review" | "apply";
    scope?: "mine";
    body: unknown;
    key: string | null;
  }[];
  /** Called once after the next review is answered: something changing before the save. */
  afterReview?: () => void;
  /** Saves already answered, by Idempotency-Key. */
  answered: Map<string, unknown>;
  operations: number;
};

const PATH =
  "*/api/v2/organizations/:organizationId/tool-permissions/:appId/:op";
const MINE_PATH =
  "*/api/v2/organizations/:organizationId/people/:personId/tool-permissions/:appId/:op";

function problem(status: number, code: string, detail: string) {
  return HttpResponse.json(
    {
      type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
      title: detail,
      status,
      detail,
      code,
      category: status === 409 ? "conflict" : "dependency",
      retryable: status === 503,
      requestId: "req_test",
    },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}

/**
 * One side of an action: what is set, what applies, and whether read-only or its kind turned off
 * blocks it. `kindOff` undefined: a server without kinds turned off, which leaves the field out.
 */
function levelOf(
  level: string,
  readOnly: boolean,
  read: boolean,
  kindOff?: boolean,
) {
  const blockedByReadOnly = readOnly && !read;
  return {
    stored: level,
    effective: blockedByReadOnly || kindOff ? "blocked" : level,
    blockedByReadOnly,
    ...(kindOff === undefined ? {} : { blockedByGroup: kindOff }),
  };
}

/** The kinds turned off after a proposal, or undefined on a server without them. */
function kindsAfter(
  state: ToolPermissionsServer,
  groups: { group: string; blocked: boolean }[] | undefined,
): string[] | undefined {
  const before = state.app.organizationBlockedGroups;
  if (before === undefined) return undefined;
  const after = new Set(before);
  for (const kind of groups ?? [])
    if (kind.blocked) after.add(kind.group);
    else after.delete(kind.group);
  return [...after];
}

const STRICTNESS: Record<string, number> = {
  always_allow: 0,
  needs_approval: 1,
  members_choose: 1,
  always_ask: 2,
  blocked: 3,
};

/** What a proposal would do, worked out as the server does, from what is set now. */
export function reviewOf(
  state: ToolPermissionsServer,
  proposal: {
    readOnly?: boolean;
    changes?: { toolName: string; level: string }[];
    groups?: { group: string; blocked: boolean }[];
  },
): ToolPermissionsReview {
  const before = state.app.organizationReadOnly;
  const after = proposal.readOnly ?? before;
  const kindsBefore = state.app.organizationBlockedGroups;
  const kindsLater = kindsAfter(state, proposal.groups);
  const changed = new Map(
    (proposal.changes ?? []).map((change) => [change.toolName, change.level]),
  );
  const rows: ToolPermissionsReviewRow[] = (state.app.tools ?? []).map(
    (tool) => {
      const group = actionGroupOf(tool);
      const read = group === "read";
      const stored = state.levels[tool.name] ?? "members_choose";
      const was = levelOf(stored, before, read, kindsBefore?.includes(group));
      const will = levelOf(
        changed.get(tool.name) ?? stored,
        after,
        read,
        kindsLater?.includes(group),
      );
      const delta =
        (STRICTNESS[will.effective] ?? 0) - (STRICTNESS[was.effective] ?? 0);
      return {
        toolName: tool.name,
        ref: `${state.app.id}/${tool.name}`,
        ...(tool.title ? { title: tool.title } : {}),
        description: tool.description ?? "",
        group,
        before: was,
        after: will,
        transition:
          delta > 0 ? "tightens" : delta < 0 ? "loosens" : "unchanged",
        locked: null,
      };
    },
  );
  const reads = rows.filter((row) => row.group === "read").length;
  const willChange = rows.filter(
    (row) => row.transition !== "unchanged",
  ).length;
  return {
    appId: state.app.id,
    appName: state.app.title,
    scope: "organization",
    readOnly: { before, after },
    ...(kindsBefore === undefined || kindsLater === undefined
      ? {}
      : {
          groups: [
            ...new Set([
              ...rows.map((row) => row.group),
              ...kindsBefore,
              ...kindsLater,
            ]),
          ].map((group) => ({
            group,
            actions: rows.filter((row) => row.group === group).length,
            before: kindsBefore.includes(group),
            after: kindsLater.includes(group),
          })),
        }),
    totals: {
      actions: rows.length,
      reads,
      changes: rows.length - reads,
      willChange,
      alreadyBlocked: rows.filter(
        (row) => row.group !== "read" && row.before.effective === "blocked",
      ).length,
      unchanged: rows.length - willChange,
    },
    loosens: rows.some((row) => row.transition === "loosens"),
    rows,
    // Stands for the proposal and everything it was worked out from.
    reviewToken: `review:${JSON.stringify([proposal, before, kindsBefore, state.levels, (state.app.tools ?? []).length])}`,
  };
}

/**
 * What a person's proposal for their own Bots would do, as the server works it out
 * (`reviewToolPermissions` at scope mine): an action Read only or an admin's Blocked holds is locked,
 * and naming one is refused; under an admin's Always ask only a stricter level is taken.
 */
export function reviewMineOf(
  state: ToolPermissionsServer,
  proposal: { changes?: { toolName: string; level: string }[] },
): ToolPermissionsReview | { refused: string } {
  const readOnly = state.app.organizationReadOnly;
  const changed = new Map(
    (proposal.changes ?? []).map((change) => [change.toolName, change.level]),
  );
  if (changed.size === 0) return { refused: "Choose at least one change." };
  const effectiveOf = (own: string, everybody: string | undefined) =>
    everybody === "blocked"
      ? "blocked"
      : everybody === "always_ask" && own !== "blocked"
        ? "always_ask"
        : own;
  const rows: ToolPermissionsReviewRow[] = [];
  for (const tool of state.app.tools ?? []) {
    const group = actionGroupOf(tool);
    const kindOff =
      state.app.organizationBlockedGroups?.includes(group) === true;
    const blocked = (readOnly && group !== "read") || kindOff;
    const everybody = state.levels[tool.name];
    const stored = state.mine[tool.name] ?? "needs_approval";
    const wanted = changed.get(tool.name);
    const locked = blocked
      ? {
          reason: kindOff
            ? `Your admin turned off ${group} in ${state.app.title} for everyone in the organization.`
            : `Your admin made ${state.app.title} read-only for everyone in the organization.`,
        }
      : everybody === "blocked"
        ? {
            reason: "Your admin blocked this for everyone in the organization.",
          }
        : null;
    if (wanted !== undefined && locked)
      return { refused: `You can't change ${tool.name}.` };
    if (
      wanted !== undefined &&
      everybody === "always_ask" &&
      (STRICTNESS[wanted] ?? 0) < (STRICTNESS.always_ask ?? 0)
    )
      return { refused: `You can only block ${tool.name}.` };
    const after = wanted ?? stored;
    const was = {
      stored,
      effective: blocked ? "blocked" : effectiveOf(stored, everybody),
      blockedByReadOnly: readOnly && group !== "read",
      ...(state.app.organizationBlockedGroups === undefined
        ? {}
        : { blockedByGroup: kindOff }),
    };
    const will = {
      stored: after,
      effective: blocked ? "blocked" : effectiveOf(after, everybody),
      blockedByReadOnly: readOnly && group !== "read",
      ...(state.app.organizationBlockedGroups === undefined
        ? {}
        : { blockedByGroup: kindOff }),
    };
    const delta =
      (STRICTNESS[will.effective] ?? 0) - (STRICTNESS[was.effective] ?? 0);
    rows.push({
      toolName: tool.name,
      ref: `${state.app.id}/${tool.name}`,
      ...(tool.title ? { title: tool.title } : {}),
      description: tool.description ?? "",
      group,
      before: was,
      after: will,
      transition: delta > 0 ? "tightens" : delta < 0 ? "loosens" : "unchanged",
      locked,
    } as ToolPermissionsReviewRow);
  }
  const reads = rows.filter((row) => row.group === "read").length;
  const willChange = rows.filter(
    (row) => row.transition !== "unchanged",
  ).length;
  return {
    appId: state.app.id,
    appName: state.app.title,
    scope: "mine",
    readOnly: null,
    totals: {
      actions: rows.length,
      reads,
      changes: rows.length - reads,
      willChange,
      alreadyBlocked: rows.filter(
        (row) => row.group !== "read" && row.before.effective === "blocked",
      ).length,
      unchanged: rows.length - willChange,
    },
    loosens: rows.some((row) => row.transition === "loosens"),
    rows,
    reviewToken: `mine:${JSON.stringify([proposal, readOnly, state.app.organizationBlockedGroups, state.levels, state.mine])}`,
  } as ToolPermissionsReview;
}

function afterReview(state: ToolPermissionsServer) {
  const then = state.afterReview;
  state.afterReview = undefined;
  then?.();
}

/** The handlers, answering for `state` and recording what they were sent. */
export function toolPermissionsHandlers(state: ToolPermissionsServer) {
  return [
    http.post(MINE_PATH, async ({ request, params }) => {
      if (params.appId !== state.app.id || params.personId !== "me")
        return HttpResponse.json({ detail: "No such app." }, { status: 404 });
      const key = request.headers.get("idempotency-key");
      const raw = await request.json();
      if (params.op === "review") {
        state.sent.push({ op: "review", scope: "mine", body: raw, key });
        const review = reviewMineOf(
          state,
          ReviewToolPermissionsBody.parse(raw),
        );
        if ("refused" in review)
          return problem(400, "INVALID_TOOL_PERMISSIONS", review.refused);
        const answer = ReviewToolPermissionsResponse.parse(review);
        afterReview(state);
        return HttpResponse.json(answer);
      }
      if (params.op !== "apply")
        return HttpResponse.json({ detail: "Not here." }, { status: 404 });
      state.sent.push({ op: "apply", scope: "mine", body: raw, key });
      if (!key)
        return HttpResponse.json({ detail: "Key needed." }, { status: 400 });
      const again = state.answered.get(key);
      if (again) return HttpResponse.json(again);
      const { reviewToken, ...proposal } = ApplyToolPermissionsBody.parse(raw);
      const review = reviewMineOf(state, proposal);
      if ("refused" in review)
        return problem(400, "INVALID_TOOL_PERMISSIONS", review.refused);
      if (review.reviewToken !== reviewToken)
        return problem(
          409,
          "REVIEW_OUTDATED",
          `${state.app.title}'s permissions changed since you reviewed them. Nothing was saved. Review the changes again.`,
        );
      for (const change of proposal.changes ?? [])
        if (change.level === "needs_approval")
          delete state.mine[change.toolName];
        else state.mine[change.toolName] = change.level;
      state.operations += 1;
      const answer = ApplyToolPermissionsResponse.parse({
        operationId: `op_${state.operations}`,
        review,
      });
      state.answered.set(key, answer);
      return HttpResponse.json(answer);
    }),
    http.post(PATH, async ({ request, params }) => {
      if (params.appId !== state.app.id)
        return HttpResponse.json({ detail: "No such app." }, { status: 404 });
      const key = request.headers.get("idempotency-key");
      const raw = await request.json();
      if (params.op === "review") {
        state.sent.push({ op: "review", body: raw, key });
        const body = ReviewOrganizationToolPermissionsBody.parse(raw);
        if (state.catalogUnavailable > 0) {
          state.catalogUnavailable -= 1;
          return problem(
            503,
            "CATALOG_UNAVAILABLE",
            `Couldn't load ${state.app.title}'s actions, so nothing was changed. Try again in a moment.`,
          );
        }
        const answer = ReviewOrganizationToolPermissionsResponse.parse(
          reviewOf(state, body),
        );
        afterReview(state);
        return HttpResponse.json(answer);
      }
      if (params.op !== "apply")
        return HttpResponse.json({ detail: "Not here." }, { status: 404 });
      state.sent.push({ op: "apply", body: raw, key });
      if (!key)
        return HttpResponse.json({ detail: "Key needed." }, { status: 400 });
      const again = state.answered.get(key);
      if (again) return HttpResponse.json(again);
      const { reviewToken, ...proposal } =
        ApplyOrganizationToolPermissionsBody.parse(raw);
      const review = reviewOf(state, proposal);
      if (review.reviewToken !== reviewToken)
        return problem(
          409,
          "REVIEW_OUTDATED",
          `${state.app.title}'s permissions changed since you reviewed them. Nothing was saved. Review the changes again.`,
        );
      // All of it at once: read-only, then every level.
      if (proposal.readOnly !== undefined)
        state.app.organizationReadOnly = proposal.readOnly;
      for (const change of proposal.changes ?? [])
        state.levels[change.toolName] = change.level;
      const kinds = kindsAfter(state, proposal.groups);
      if (kinds !== undefined) state.app.organizationBlockedGroups = kinds;
      state.operations += 1;
      const saved: ToolPermissionsResult = {
        operationId: `op_${state.operations}`,
        review,
      };
      const answer = ApplyOrganizationToolPermissionsResponse.parse(saved);
      state.answered.set(key, answer);
      return HttpResponse.json(answer);
    }),
  ];
}

/**
 * Google Calendar as the reported conversation had it: 50 actions, 22 confirmed reads, and two of the
 * 28 changes already blocked for everybody.
 */
export function googleCalendar(): ToolPermissionsServer {
  const tools: NonNullable<TodayServer["tools"]> = [];
  for (let index = 1; index <= 22; index += 1)
    tools.push({
      name: `GOOGLECALENDAR_LIST_${String(index).padStart(2, "0")}`,
      description: `Lists calendar things, number ${index}.`,
      effect: "read",
    });
  for (let index = 1; index <= 28; index += 1)
    tools.push({
      name: `GOOGLECALENDAR_CHANGE_${String(index).padStart(2, "0")}`,
      description: `Changes calendar things, number ${index}.`,
      effect: "write",
      destructive: index <= 3,
    });
  return {
    app: {
      id: "googlecalendar",
      title: "Google Calendar",
      vendor: "Google",
      provenance: "composio",
      authScheme: "OAUTH2",
      hasCredential: true,
      toolsRefreshedAt: null,
      lastError: null,
      addedBy: "admin@example.com",
      tools,
      withdrawn: [],
      accountMode: "personal",
      ownerGrants: "any",
      ownerGrantsChosen: null,
      organizationReadOnly: false,
    },
    levels: {
      GOOGLECALENDAR_CHANGE_01: "blocked",
      GOOGLECALENDAR_CHANGE_02: "blocked",
    },
    mine: {},
    catalogUnavailable: 0,
    sent: [],
    answered: new Map(),
    operations: 0,
  };
}
