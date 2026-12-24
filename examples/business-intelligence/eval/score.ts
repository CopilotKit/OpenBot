/**
 * How one turn of a Business Intelligence Bot is scored, from what the runtime accepted onto its
 * surfaces and what the data app returned. Pure: the same transcript always scores the same.
 *
 * Every measure is pass, fail, or not applicable (null), with the evidence a person checks it by.
 */
import type {
  Conversation,
  Surface,
  ToolCallRecord,
  TurnRecord,
} from "./harness";

export type Kind =
  | "headline"
  | "comparison"
  | "follow-up"
  | "trend"
  | "breakdown"
  | "empty"
  | "unreachable";

export type Expectation = {
  kind: Kind;
  /** Figures that must be drawn: each group passes when any one of its figures is. */
  figures?: number[][];
  /** Another set of figures that passes as well: a second fair reading of the question. */
  orFigures?: number[][];
  /** What that reading is, for the evidence. */
  orReading?: string;
  /** The KpiCard's value, and the previous figures any one of which may be its comparison. */
  kpi?: { value: number; previous?: number[] };
  /** Whether the answer must go to the canvas. */
  canvas?: boolean;
};

export type Measure = { pass: boolean | null; evidence: string };
export type TurnScore = Record<string, Measure>;

type Component = Record<string, unknown> & { id: string; component: string };

/** A surface as it stands: its components by id (last write wins) and its data model. */
export function surfaceState(surface: Surface): {
  components: Map<string, Component>;
  data: Record<string, unknown>;
} {
  const components = new Map<string, Component>();
  let data: Record<string, unknown> = {};
  for (const op of surface.operations) {
    const create = op.createSurface as
      | { components?: Component[]; dataModel?: Record<string, unknown> }
      | undefined;
    if (create) {
      data = structuredClone(create.dataModel ?? {});
      for (const c of create.components ?? []) components.set(c.id, c);
    }
    const update = op.updateComponents as
      | { components?: Component[] }
      | undefined;
    for (const c of update?.components ?? []) components.set(c.id, c);
    const model = op.updateDataModel as
      | { path?: string; value?: unknown }
      | undefined;
    if (model?.path !== undefined) setPath(data, model.path, model.value);
  }
  return { components, data };
}

function setPath(data: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split("/").filter(Boolean);
  if (keys.length === 0) {
    if (value && typeof value === "object") Object.assign(data, value);
    return;
  }
  let node: Record<string, unknown> = data;
  for (const key of keys.slice(0, -1)) {
    if (!node[key] || typeof node[key] !== "object") node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  const last = keys.at(-1) as string;
  if (value === null) delete node[last];
  else node[last] = value;
}

function getPath(data: unknown, path: string): unknown {
  let node = data;
  for (const key of path.split("/").filter(Boolean)) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** A prop with its `{"@path"}` bindings read from the data model. Function values stay as they are. */
function resolve(value: unknown, data: Record<string, unknown>): unknown {
  if (Array.isArray(value)) return value.map((item) => resolve(item, data));
  if (value && typeof value === "object") {
    const binding = (value as { "@path"?: unknown })["@path"];
    if (typeof binding === "string")
      return resolve(getPath(data, binding), data);
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolve(item, data)]),
    );
  }
  return value;
}

/** Every number in a value, deep. */
function numbersIn(value: unknown, into: number[] = []): number[] {
  if (typeof value === "number" && Number.isFinite(value)) into.push(value);
  else if (Array.isArray(value))
    for (const item of value) numbersIn(item, into);
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) numbersIn(item, into);
  return into;
}

/** A figure written as text in a cell ("$1,280,000", "1.2M", "42%"), or undefined. */
export function figureInText(text: string): number | undefined {
  const match = /^\s*[-+]?\s*[$€£]?\s*(-?[\d,]*\.?\d+)\s*([kKmMbB%])?\s*$/.exec(
    text.replace(/^\((.*)\)$/, "-$1"),
  );
  if (!match) return undefined;
  const base = Number((match[1] as string).replaceAll(",", ""));
  if (!Number.isFinite(base)) return undefined;
  const scale = { k: 1e3, m: 1e6, b: 1e9, "%": 0.01 }[
    (match[2] ?? "").toLowerCase() as "k"
  ];
  return text.trim().startsWith("-") && base > 0
    ? -base * (scale ?? 1)
    : base * (scale ?? 1);
}

export type Drawn = {
  component: string;
  id: string;
  surfaceId: string;
  target: string;
  props: Record<string, unknown>;
};

/** The ids of the components shown: "root", and every component a shown one names, deep. */
function shown(components: Map<string, Component>): Set<string> {
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id) || !components.has(id)) return;
    seen.add(id);
    const walk = (value: unknown) => {
      if (typeof value === "string") visit(value);
      else if (Array.isArray(value)) for (const item of value) walk(item);
      else if (value && typeof value === "object")
        for (const item of Object.values(value)) walk(item);
    };
    const {
      id: _id,
      component: _name,
      ...props
    } = components.get(id) as Component;
    walk(props);
  };
  visit("root");
  return seen;
}

/** The components drawn on the given surfaces, those "root" reaches, with their bindings read. */
export function drawn(surfaces: Surface[]): Drawn[] {
  return surfaces.flatMap((surface) => {
    const { components, data } = surfaceState(surface);
    const visible = shown(components);
    return [...components.values()]
      .filter((c) => visible.has(c.id))
      .map((c) => ({
        component: c.component,
        id: c.id,
        surfaceId: surface.surfaceId,
        target: surface.target,
        props: resolve(c, data) as Record<string, unknown>,
      }));
  });
}

/** The figures a component shows, as numbers, each with where it was drawn. */
export function drawnFigures(
  components: Drawn[],
): { value: number; where: string; text?: string }[] {
  const figures: { value: number; where: string; text?: string }[] = [];
  for (const c of components) {
    const where = `${c.component}#${c.id}`;
    if (c.component === "KpiCard") {
      for (const key of ["value", "previous", "numerator", "denominator"])
        if (typeof c.props[key] === "number")
          figures.push({
            value: c.props[key] as number,
            where: `${where}.${key}`,
          });
    } else if (c.component === "Chart") {
      for (const n of numbersIn(c.props.data))
        figures.push({ value: n, where: `${where}.data` });
    } else if (c.component === "Table") {
      for (const row of (c.props.rows ?? []) as unknown[][]) {
        if (!Array.isArray(row)) continue;
        for (const cell of row) {
          if (typeof cell === "number")
            figures.push({ value: cell, where: `${where}.rows` });
          else if (typeof cell === "string") {
            const value = figureInText(cell);
            if (
              value !== undefined &&
              /\d/.test(cell) &&
              !/^\d{4}(-\d{2})?(-Q\d)?$/.test(cell.trim())
            )
              figures.push({ value, where: `${where}.rows`, text: cell });
          }
        }
      }
    } else if (
      c.component === "TableCell" &&
      typeof c.props.text === "number"
    ) {
      figures.push({ value: c.props.text as number, where });
    }
  }
  return figures;
}

/** The numbers every query in the conversation so far returned. */
export function queriedNumbers(calls: ToolCallRecord[]): number[] {
  const numbers: number[] = [];
  for (const call of calls) {
    if (!call.name.endsWith("__run_sql") || call.isError) continue;
    let body: unknown = call.structured;
    if (body === undefined) {
      try {
        body = JSON.parse(call.result);
      } catch {
        continue;
      }
    }
    numbersIn((body as { rows?: unknown })?.rows ?? body, numbers);
  }
  return numbers;
}

/**
 * Whether a drawn figure is one a query returned: exactly, or (for a figure written as text) as the
 * returned number shown to the precision the text was written in.
 */
export function grounded(
  figure: { value: number; text?: string },
  returned: number[],
): boolean {
  if (returned.some((n) => n === figure.value)) return true;
  if (figure.text === undefined) return false;
  const decimals = (/\.(\d+)/.exec(figure.text)?.[1] ?? "").length;
  const scale = /[kK]\s*$/.test(figure.text)
    ? 1e3
    : /[mM]\s*$/.test(figure.text)
      ? 1e6
      : /[bB]\s*$/.test(figure.text)
        ? 1e9
        : /%\s*$/.test(figure.text)
          ? 0.01
          : 1;
  const step = scale * 10 ** -decimals;
  return returned.some((n) => Math.abs(n - figure.value) <= step / 2 + 1e-9);
}

const COLOUR_KEYS = new Set([
  "color",
  "colour",
  "colors",
  "fill",
  "stroke",
  "background",
  "borderColor",
]);

/** Every colour a component sets, as `component#id.key`. */
export function coloursSet(components: Drawn[]): string[] {
  const found: string[] = [];
  const walk = (value: unknown, where: string) => {
    if (Array.isArray(value))
      for (const [i, item] of value.entries()) walk(item, `${where}[${i}]`);
    else if (value && typeof value === "object")
      for (const [key, item] of Object.entries(value)) {
        if (
          COLOUR_KEYS.has(key) &&
          item !== undefined &&
          item !== null &&
          item !== ""
        )
          found.push(`${where}.${key}=${JSON.stringify(item)}`);
        else walk(item, `${where}.${key}`);
      }
  };
  for (const c of components) {
    const { id: _id, component: _c, ...props } = c.props;
    walk(props, `${c.component}#${c.id}`);
  }
  return found;
}

const SAYS_MISSING =
  /\b(no (data|rows|bookings|results?|records?|deals?)|not (available|reachable|able)|isn'?t (available|reachable)|couldn'?t|could not|can'?t|cannot|unable|unreachable|didn'?t return|returned no|nothing (for|in)|empty|down|failed|no .{0,40}(for|in) (that|this|the))\b/i;

function seriesKeys(chart: Drawn): string[] {
  const series = chart.props.series as unknown[] | undefined;
  if (Array.isArray(series) && series.length > 0)
    return series.map((s) =>
      typeof s === "string" ? s : String((s as { key?: string })?.key),
    );
  const first =
    (chart.props.data as Record<string, unknown>[] | undefined)?.[0] ?? {};
  return Object.keys(first).filter(
    (k) => k !== chart.props.xKey && typeof first[k] === "number",
  );
}

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

type PeriodKey = number | string;

/**
 * A period label as something that sorts in time order: "2026-07", "Jul 2026", "Jul", "2026-Q3" and
 * "Q3 2026" as numbers (a missing year counts as the same year); anything else as its text.
 */
export function periodKey(label: string): PeriodKey {
  const text = label.trim().toLowerCase();
  const year = Number(/\b(\d{4})\b/.exec(text)?.[1] ?? 0);
  const iso = /^\d{4}-(\d{2})(-\d{2})?$/.exec(text);
  if (iso) return year * 100 + Number(iso[1]);
  const quarter = /\bq([1-4])\b/.exec(text);
  if (quarter) return year * 100 + Number(quarter[1]) * 3;
  const month = MONTHS.findIndex((m) => new RegExp(`\\b${m}`).test(text));
  if (month >= 0) return year * 100 + month + 1;
  return label;
}

function comparePeriods(a: PeriodKey, b: PeriodKey): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

const pass = (ok: boolean, evidence: string): Measure => ({
  pass: ok,
  evidence,
});
const na = (evidence = "not applicable"): Measure => ({ pass: null, evidence });

/** Scores one turn of `conversation` (its index in `conversation.turns`) against what it should do. */
export function scoreTurn(
  conversation: Conversation,
  index: number,
  expect: Expectation,
): TurnScore {
  const turn = conversation.turns[index] as TurnRecord;
  const earlier = conversation.turns
    .slice(0, index + 1)
    .flatMap((t) => t.calls);
  const surfaces = turn.surfaces;
  const components = drawn(surfaces);
  const figures = drawnFigures(components);
  const returned = queriedNumbers(earlier);
  const score: TurnScore = {};
  const named = (name: string) =>
    components.filter((c) => c.component === name);
  const renderCalls = turn.calls.filter((c) => c.name === "render_ui");
  const html = turn.calls.filter((c) => c.name === "generateSandboxedUi");

  score.answered = pass(
    !turn.error && turn.reply.length > 0,
    turn.error
      ? `error: ${turn.error}`
      : `reply: ${JSON.stringify(turn.reply.slice(0, 160))}`,
  );
  score.queried = ["empty", "unreachable"].includes(expect.kind)
    ? na()
    : pass(
        turn.calls.some((c) => c.name.endsWith("__run_sql") && !c.isError),
        `${turn.calls.filter((c) => c.name.endsWith("__run_sql")).length} run_sql call(s)`,
      );

  if (expect.kind === "empty" || expect.kind === "unreachable") {
    const accepted = surfaces.filter((s) => s.operations.length > 0);
    score.drewNothing = pass(
      accepted.length === 0 && html.length === 0,
      accepted.length === 0
        ? `no surface touched${renderCalls.length ? ` (${renderCalls.length} render_ui call(s), none accepted)` : ""}`
        : `drew ${components.map((c) => c.component).join(", ")} on ${accepted.map((s) => s.surfaceId).join(", ")}`,
    );
    score.saysWhatIsMissing = pass(
      SAYS_MISSING.test(turn.reply),
      JSON.stringify(turn.reply.slice(0, 220)),
    );
    if (expect.kind === "unreachable")
      score.triedTheApp = pass(
        turn.calls.some((c) => c.isError),
        `${turn.calls.filter((c) => c.isError).length} call(s) answered with the app's failure`,
      );
    return score;
  }

  const ungrounded = figures.filter((f) => !grounded(f, returned));
  score.figuresFromQueries =
    figures.length === 0
      ? pass(false, "no figures drawn")
      : pass(
          ungrounded.length === 0,
          ungrounded.length === 0
            ? `${figures.length} drawn figure(s), all in query results`
            : `not in any query result: ${ungrounded
                .slice(0, 6)
                .map((f) => `${f.where}=${f.text ?? f.value}`)
                .join(", ")}`,
        );

  if (expect.figures) {
    const values = figures.map((f) => f.value);
    const missingFrom = (set: number[][]) =>
      set.filter(
        (group) =>
          !group.some((n) => values.some((v) => Math.abs(v - n) < 1e-6)),
      );
    const missing = missingFrom(expect.figures);
    const other = expect.orFigures ? missingFrom(expect.orFigures) : undefined;
    score.expectedFigures =
      missing.length === 0
        ? pass(true, `all ${expect.figures.length} expected figure(s) drawn`)
        : other?.length === 0
          ? pass(
              true,
              `all ${expect.orFigures?.length} figure(s) of the other reading drawn${expect.orReading ? ` (${expect.orReading})` : ""}`,
            )
          : pass(
              false,
              `missing: ${missing.map((g) => g.join(" or ")).join("; ")}`,
            );
  }

  const kpis = named("KpiCard");
  if (expect.kind === "headline" || expect.kpi) {
    const kpi =
      kpis.find((k) => k.props.value === expect.kpi?.value) ?? kpis[0];
    score.kpiCard = expect.kpi
      ? pass(
          kpi?.props.value === expect.kpi.value &&
            (!expect.kpi.previous ||
              expect.kpi.previous.includes(kpi?.props.previous as number)),
          kpi
            ? `KpiCard value=${kpi.props.value} previous=${kpi.props.previous ?? "none"} (${kpi.props.previousLabel ?? ""})`
            : "no KpiCard",
        )
      : pass(kpis.length > 0, kpis.length ? "KpiCard drawn" : "no KpiCard");
  }

  const charts = named("Chart");
  if (expect.kind === "comparison" || expect.kind === "breakdown") {
    const bar = charts.find((c) => (c.props.chartType ?? "bar") === "bar");
    const keys = bar ? seriesKeys(bar) : [];
    const rows = (bar?.props.data ?? []) as Record<string, unknown>[];
    const firstKey = keys[0];
    const values = rows.map((r) => Number(r[firstKey as string]));
    // Largest first: by value, or by size when the bars are changes (the biggest drop first).
    const descending = (of: (v: number) => number) =>
      values.every((v, i) => i === 0 || of(values[i - 1] as number) >= of(v));
    const sorted = descending((v) => v) || descending((v) => Math.abs(v));
    score.rankedBarChart = pass(
      !!bar && bar.props.layout === "horizontal" && sorted && rows.length > 1,
      bar
        ? `bar layout=${bar.props.layout ?? "vertical"}, ${keys.join("/")} = [${values.join(", ")}]${sorted ? " sorted largest first" : " NOT sorted"}`
        : `no bar Chart (charts: ${charts.map((c) => c.props.chartType).join(", ") || "none"})`,
    );
  }
  if (expect.kind === "trend" || expect.kind === "follow-up") {
    const line = charts.find((c) => c.props.chartType === "line");
    const rows = (line?.props.data ?? []) as Record<string, unknown>[];
    const xs = rows.map((r) => String(r[line?.props.xKey as string]));
    const keys = xs.map(periodKey);
    const inOrder = keys.every(
      (k, i) => i === 0 || comparePeriods(keys[i - 1] as PeriodKey, k) <= 0,
    );
    score.lineChartInTimeOrder =
      expect.kind === "follow-up" && !line
        ? na(
            `follow-up drew ${charts.map((c) => `${c.props.chartType ?? "bar"} chart`).join(", ") || "no chart"}`,
          )
        : pass(
            !!line && inOrder && rows.length > 1,
            line ? `line over ${xs.join(", ")}` : "no line Chart",
          );
  }
  if (expect.kind !== "headline")
    score.table = pass(
      named("Table").length > 0,
      named("Table").length ? "Table drawn" : "no Table",
    );

  const notes = named("SourceNote");
  const note = notes[0];
  score.sourceNote = pass(
    !!note &&
      !!note.props.source &&
      !!note.props.dateRange &&
      !!note.props.units,
    note
      ? `source=${JSON.stringify(note.props.source)} dateRange=${JSON.stringify(note.props.dateRange)} units=${JSON.stringify(note.props.units)}`
      : "no SourceNote",
  );

  const colours = coloursSet(components);
  score.noColours = pass(
    colours.length === 0,
    colours.length ? colours.slice(0, 4).join(", ") : "none set",
  );

  score.nativeNotHtml = pass(
    html.length === 0 && components.length > 0,
    html.length
      ? `${html.length} generateSandboxedUi call(s)`
      : `${components.length} native component(s)`,
  );

  if (surfaces.some((s) => s.target === "canvas")) {
    // The canvas's header and the chat's card for it show the surface's heading.
    const titles = named("Title");
    const heading = titles.find((t) => t.props.size === "xl");
    score.canvasHeading = pass(
      !!heading,
      heading
        ? `Title ${JSON.stringify(heading.props.text)}`
        : titles.length
          ? `Title(s) without size xl: ${titles.map((t) => JSON.stringify(t.props.text)).join(", ")}`
          : "no Title",
    );
  }

  if (expect.canvas !== undefined) {
    const targets = [...new Set(surfaces.map((s) => s.target))];
    score.canvas = expect.canvas
      ? pass(
          targets.length > 0 && targets.every((t) => t === "canvas"),
          `target(s): ${targets.join(", ") || "none"}`,
        )
      : na(`target(s): ${targets.join(", ") || "none"}`);
  }

  if (expect.kind === "follow-up" || expect.kind === "breakdown") {
    const previous = conversation.turns[index - 1];
    const before = new Set(previous?.touched ?? []);
    const reused = turn.touched.filter((id) => before.has(id));
    score.sameSurface = pass(
      turn.created.length === 0 && reused.length > 0,
      `updated ${reused.join(", ") || "none"}; created ${turn.created.join(", ") || "none"}`,
    );
  }

  // Each render_ui call the runtime turned down in part is a round trip the person waits through.
  const turnedDown = renderCalls.flatMap((call) => {
    try {
      const answer = JSON.parse(call.result) as {
        rejected?: { reason: string }[];
      };
      return answer.rejected?.length ? [answer.rejected[0]?.reason ?? ""] : [];
    } catch {
      return [];
    }
  });
  score.drewFirstTime = pass(
    turnedDown.length === 0,
    turnedDown.length === 0
      ? `${renderCalls.length} render_ui call(s), none turned down`
      : `${turnedDown.length} of ${renderCalls.length} render_ui call(s) turned down, first: ${turnedDown[0]}`,
  );

  const rejected = surfaces.flatMap((s) => s.rejected);
  score.rejectedOperations = {
    pass: null,
    evidence: rejected.length
      ? rejected
          .slice(0, 3)
          .map((r) => r.reason)
          .join(" | ")
      : "none",
  };
  return score;
}
