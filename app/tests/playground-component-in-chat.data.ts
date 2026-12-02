/**
 * Two components an admin published in the Playground, as the server lists them, for
 * playground-component-in-chat. Both are the Playground's own starter card, as the end-to-end run
 * published it.
 */

export const BOT = "general-assistant";

const STARTER_SOURCE = {
  html: `<div class="card">\n  <h3 id="title">Untitled</h3>\n  <p id="body"></p>\n</div>`,
  css: `.card { font: 14px system-ui; border: 1px solid #e5e5e5; border-radius: 8px; padding: 12px; }\n.card h3 { margin: 0 0 4px; font-size: 15px; }`,
  jsFunctions: `// The arguments are on window.__args by the time this runs.\nconst args = window.__args || {};\ndocument.getElementById("title").textContent = args.title || "Untitled";\ndocument.getElementById("body").textContent = args.body || "";`,
  argumentSchema: {
    type: "object",
    properties: { title: { type: "string" }, body: { type: "string" } },
  },
  revision: 1,
};

function published(name: string, title: string, description: string) {
  return {
    name,
    title,
    kind: "playground",
    published: true,
    publishedAt: "2026-12-01T09:00:00.000Z",
    description,
    source: STARTER_SOURCE,
    draft: null,
    hasUnpublishedChanges: null,
    withheldFrom: null,
    functions: null,
    updatedBy: null,
    updatedAt: "2026-12-01T09:00:00.000Z",
  };
}

/** Granted to the Bot. */
export const INVOICE = published(
  "custom_invoice_card",
  "Invoice card",
  "Show an invoice with its title and what it is for.",
);

/** Published, with the Bot held back from it. */
export const PAYROLL = published(
  "custom_payroll_card",
  "Payroll card",
  "Show a payroll summary.",
);

export const INVOICE_ARGS = {
  title: "Invoice 1043",
  body: "2 hours of design review, due Monday.",
};

/** The Playground's sample arguments for the same card, for the side-by-side screenshot. */
export const PLAYGROUND_SAMPLE = INVOICE_ARGS;
