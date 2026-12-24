import type {
  Boundaries,
  BoundariesInput,
  BoundaryRule,
  BoundaryRuleChange,
  BoundaryRuleNew,
} from "@/lib/api/generated/model";
import { PERMIT_EVERYTHING } from "@/lib/boundaries/rules";

/**
 * The boundaries API as the server answers it, for the Boundaries screens' tests: one stored
 * boundary that every tab reads and changes, and every write applied as the server applies it.
 *
 * - PUT replaces the mode and every rule with what it is sent (released apps still send it).
 * - PATCH on the boundaries changes the mode alone.
 * - POST a rule adds it after the rules in force.
 * - PATCH a rule changes only the fields sent; DELETE removes it. A rule no longer in force is a 404.
 *
 * Each write applies to the boundary as stored when it arrives, never to what the tab read, so a
 * test can hold a screen to sending only what the admin changed.
 */

export const ORGANIZATION = "/api/v2/organizations/default";
const BOUNDARIES = `${ORGANIZATION}/boundaries`;

/** A rule as the server answers it, decided in Cedar unless it has only CEL. */
export function rule(
  id: string,
  fields: Partial<BoundaryRule> & { cedar?: string | null },
): BoundaryRule {
  const cedar = fields.cedar ?? null;
  return {
    id,
    effect: "forbid",
    language: cedar ? "cedar" : "cel",
    cedar,
    cel: null,
    name: null,
    description: null,
    english: null,
    englishFrom: null,
    conversion: null,
    ...fields,
  };
}

/** The rule that allows whatever no forbid rule stops. */
export const everythingElse = rule("rule_rest", {
  effect: "permit",
  cedar: PERMIT_EVERYTHING,
  cel: "true",
});

/** The boundaries as the server answers them: the records, and the CEL view beside them. */
export function boundaries(
  rules: BoundaryRule[],
  mode: Boundaries["mode"] = "enforce",
): Boundaries {
  const cel = (effect: string) =>
    rules
      .filter((one) => one.effect === effect && one.cel)
      .map((one) => one.cel as string);
  return { mode, rules, deny: cel("forbid"), allow: cel("permit"), labels: {} };
}

/** One write a screen sent: its method, its address under the boundaries, and its body. */
export type BoundaryWrite = { method: string; path: string; body: unknown };

const NOTHING_REPLAYED = {
  scanned: 0,
  wouldRefuse: 0,
  wouldAllow: 0,
  unchanged: 0,
  changes: [],
};

let made = 0;
function newId() {
  made += 1;
  return `rule_new_${made}`;
}

function gone() {
  return Response.json(
    {
      type: "https://open.bot/errors/boundary-rule-not-found",
      title: "Boundary rule not found.",
      status: 404,
      detail: "This rule isn't in place anymore. It may have been removed.",
      code: "BOUNDARY_RULE_NOT_FOUND",
    },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

/** A text sent for a rule: its Cedar, or CEL the server keeps until it moves it to Cedar. */
function decidedBy(text: { cedar?: string | null; cel?: string | null }) {
  return text.cedar
    ? { cedar: text.cedar, cel: null, language: "cedar" as const }
    : { cedar: null, cel: text.cel ?? null, language: "cel" as const };
}

/**
 * The fake server. `answer` serves one request to the boundaries, or returns undefined for any
 * other address. `stored` is the boundary as saved now, and `writes` every write in order.
 */
export function boundariesServer(initial: Boundaries) {
  const server = {
    stored: initial,
    writes: [] as BoundaryWrite[],
    replayed: [] as unknown[],
    replay: (_candidate: BoundariesInput): Response =>
      Response.json(NOTHING_REPLAYED),
    answer(path: string, init?: RequestInit): Response | undefined {
      if (!path.startsWith(BOUNDARIES)) return undefined;
      const method = init?.method ?? "GET";
      const at = path.slice(BOUNDARIES.length);
      const body =
        init?.body === undefined ? undefined : JSON.parse(String(init.body));
      if (at === "/replay" && method === "POST") {
        const { boundaries: candidate } = body as {
          boundaries: BoundariesInput;
        };
        server.replayed.push(candidate);
        return server.replay(candidate);
      }
      if (method === "GET" && at === "") return Response.json(server.stored);
      server.writes.push({ method, path: at, body });
      const rules = server.stored.rules ?? [];
      const save = (next: BoundaryRule[], mode = server.stored.mode) => {
        server.stored = boundaries(next, mode);
        return Response.json(server.stored);
      };
      if (at === "" && method === "PUT") {
        const sent = body as BoundariesInput;
        return save(
          (sent.rules ?? []).map((one) => {
            const was = rules.find((kept) => kept.id && kept.id === one.id);
            return rule(one.id ?? newId(), {
              effect: one.effect,
              ...decidedBy(one),
              name: one.name ?? null,
              description: one.description ?? null,
              english:
                one.english === undefined
                  ? (was?.english ?? null)
                  : one.english || null,
            });
          }),
          sent.mode,
        );
      }
      if (at === "" && method === "PATCH")
        return save(rules, (body as { mode: Boundaries["mode"] }).mode);
      if (at === "/rules" && method === "POST") {
        const added = body as BoundaryRuleNew;
        return save([
          ...rules,
          rule(newId(), {
            effect: added.effect,
            ...decidedBy(added),
            name: added.name ?? null,
            description: added.description ?? null,
            english: added.english ?? null,
            englishFrom: added.english ? "authoring" : null,
          }),
        ]);
      }
      const id = /^\/rules\/([^/]+)$/.exec(at)?.[1];
      if (id !== undefined) {
        const ruleId = decodeURIComponent(id);
        const was = rules.find((one) => one.id === ruleId);
        if (!was) return gone();
        if (method === "DELETE")
          return save(rules.filter((one) => one !== was));
        if (method === "PATCH") {
          const change = body as BoundaryRuleChange;
          const changed: BoundaryRule = {
            ...was,
            ...(change.cedar !== undefined || change.cel !== undefined
              ? { ...decidedBy(change), conversion: null }
              : {}),
            ...(change.name !== undefined ? { name: change.name } : {}),
            ...(change.description !== undefined
              ? { description: change.description || null }
              : {}),
            ...(change.english !== undefined
              ? {
                  english: change.english || null,
                  englishFrom: change.english ? "authoring" : null,
                }
              : {}),
          };
          return save(rules.map((one) => (one === was ? changed : one)));
        }
      }
      return Response.json({ error: "unexpected" }, { status: 405 });
    },
  };
  return server;
}
