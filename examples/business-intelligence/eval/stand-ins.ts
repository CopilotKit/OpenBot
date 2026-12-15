/**
 * Stand-ins for what the Business Intelligence Bot's run will carry once the BI components and the
 * side canvas are in OpenBot's own code, used ONLY while they are not.
 *
 * The capture (capture.ts) reads the catalog and the targets from OpenBot's real provider. Where the
 * catalog already declares a component named here, OpenBot's own declaration is used and the stand-in
 * is ignored; the same for the canvas target. Each stand-in is written from the shared design of the
 * BI components (KpiCard, FilterBar, SourceNote) and the canvas, and every report names which
 * stand-ins a run used, so a result is never read as OpenBot's own catalog when it was not.
 *
 * These are prompts and schemas for a model, not copy a person reads.
 */

type CatalogComponent = {
  props: Record<string, unknown>;
  description: string;
  events?: Record<string, unknown>;
  slots?: Record<string, unknown>;
  parameterOrder?: string[];
};

const FORMAT = {
  type: "string",
  enum: ["number", "currency", "percent"],
  description:
    'Default "number". With "percent", values are fractions: 0.42 shows 42%',
};

export const STAND_IN_COMPONENTS: Record<string, CatalogComponent> = {
  KpiCard: {
    description:
      "What's the number? One headline figure with its period and, given the comparison period's figure, the change as a green or red badge, which the card works out itself. Pass raw numbers (10200000, not \"$10.2M\"); the card formats them. For a rate pass numerator and denominator instead of value.",
    props: {
      type: "object",
      properties: {
        label: { type: "string", description: 'What is measured: "Bookings"' },
        value: { type: "number", description: "The figure for the period" },
        numerator: { type: "number" },
        denominator: { type: "number" },
        format: FORMAT,
        currency: { type: "string", description: 'ISO 4217. Default "USD"' },
        unit: {
          type: "string",
          description: 'For counts that are not money: "deals", "days"',
        },
        period: { type: "string", description: 'What it covers: "Q3 2026"' },
        previous: {
          type: "number",
          description:
            "The same measure for the comparison period. The card computes the change",
        },
        previousLabel: { type: "string", description: '"vs Q2 2026"' },
        goodWhen: {
          type: "string",
          enum: ["up", "down"],
          description: 'Default "up"',
        },
        caption: { type: "string", description: "One line of takeaway" },
      },
      required: ["label"],
      additionalProperties: false,
    },
  },
  FilterBar: {
    description:
      'Date and category filters, always visible. Each filter\'s "value" is the option in effect now; give a category an "All" option. Bind onChange like a Button\'s onClick; its context carries { filter, value, label, filters }.',
    props: {
      type: "object",
      properties: {
        filters: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              kind: { type: "string", enum: ["date", "category"] },
              value: { type: "string" },
              options: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string" },
                    value: { type: "string" },
                  },
                  required: ["label", "value"],
                  additionalProperties: false,
                },
              },
            },
            required: ["id", "label", "value", "options"],
            additionalProperties: false,
          },
        },
      },
      required: ["filters"],
      additionalProperties: false,
    },
    events: {
      onChange: {
        description: "Sent when the person picks another option.",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
      },
    },
  },
  SourceNote: {
    description:
      "Where the figures came from, as one muted line under the answer: source, dates, units, filters, and Sample data when the data is a sample.",
    props: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description: 'Named as a person would: "revops_gold.bookings"',
        },
        url: { type: "string" },
        dateRange: { type: "string", description: '"1 Jul – 30 Sep 2026"' },
        units: { type: "string", description: '"USD"' },
        filters: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              value: { type: "string" },
            },
            required: ["label", "value"],
            additionalProperties: false,
          },
        },
        asOf: { type: "string" },
        sample: { type: "boolean", description: "True for sample data" },
      },
      required: ["source"],
      additionalProperties: false,
    },
  },
};

/** The side canvas, mounted as a named generative UI target. */
export const CANVAS_TARGET = "canvas";
export const STAND_IN_CANVAS_DESCRIPTION =
  "The side canvas beside the conversation. Put an analysis here: several views together, such as a KPI, a chart, a table and their source, or anything the person will explore and follow up on.";

/**
 * The captured browser run with the stand-in components its catalog lacks, and what was stood in
 * for: the components added, and whether the canvas description is the stand-in's.
 */
export function withStandIns<T extends { forwardedProps?: unknown }>(
  run: T,
): { run: T; standIns: string[] } {
  const props = structuredClone(run.forwardedProps) as {
    copilotkit?: {
      ui?: Envelope & {
        metadata?: {
          extensions?: {
            copilotkit_targets?: { id: string; description?: string }[];
          };
        };
      };
    };
  };
  const ui = props?.copilotkit?.ui;
  if (!ui) return { run, standIns: [] };
  const { envelope, added } = withStandInComponents(ui);
  Object.assign(ui, envelope);
  const canvas = ui.metadata?.extensions?.copilotkit_targets?.find(
    (target) => target.id === CANVAS_TARGET,
  );
  const standIns = [
    ...added.map((name) => `component ${name}`),
    ...(canvas?.description === STAND_IN_CANVAS_DESCRIPTION
      ? ["canvas target description"]
      : []),
  ];
  return { run: { ...run, forwardedProps: props }, standIns };
}

type Envelope = {
  "1.0": {
    inlineCatalogs: { components?: Record<string, unknown> }[];
  };
};

/**
 * The catalog in `envelope` with every stand-in component it lacks, and the names of those it added.
 * Never changes a component the catalog already declares.
 */
export function withStandInComponents(envelope: Envelope): {
  envelope: Envelope;
  added: string[];
} {
  const [catalog, ...rest] = envelope["1.0"].inlineCatalogs;
  if (!catalog?.components) return { envelope, added: [] };
  const added = Object.keys(STAND_IN_COMPONENTS).filter(
    (name) => !(name in (catalog.components ?? {})),
  );
  if (added.length === 0) return { envelope, added };
  const components = { ...catalog.components };
  for (const name of added) components[name] = STAND_IN_COMPONENTS[name];
  return {
    envelope: {
      ...envelope,
      "1.0": {
        ...envelope["1.0"],
        inlineCatalogs: [{ ...catalog, components }, ...rest],
      },
    },
    added,
  };
}
