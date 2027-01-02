import { DANA, type SeedArtifact } from "./artifacts-api";

/*
 * What the stock AG-UI agent of stand-in-agent.ts says and makes, with nothing of aimock's in it, so
 * the whole-app stand-in bundled for the browser (nav-errors.fixture.tsx) can hold the artifact the
 * agent makes.
 */

/** The saved call that the first typed follow-up should bring along. */
export const PREVIOUS_CALL = "Keep the weekend trip under $500.";
/** What the person asks the Bot for: an answer it draws in the canvas. */
export const ASKED = "Plan a weekend trip budget I can change.";
/** What the Bot says under the budget it drew. */
export const DRAWN_SAID = "Here's a budget you can change, in the canvas.";
/** What the Bot says once it made the artifact. */
export const MADE_SAID =
  "It's an artifact now, so you can keep it and share it.";

/** The budget's heading: the canvas's title, and the artifact's. */
export const BUDGET_TITLE = "Weekend trip budget";
/** The artifact the Bot makes of the budget. */
export const BUDGET_ID = "Wb7Tq2Hx5Kd9Lm3Ns6Pv1Z";

/** The artifact `artifact_create` made, as the spec-checked artifacts server holds it once made. */
export function budgetArtifact(conversationId: string): SeedArtifact {
  return {
    id: BUDGET_ID,
    title: BUDGET_TITLE,
    kind: "document",
    owner: DANA,
    conversationId,
    versions: [
      {
        author: { kind: "bot", id: "ledger", name: "Ledger" },
        note: null,
        createdAt: "2026-12-31T10:10:00.000Z",
        content: {
          markdown: `# ${BUDGET_TITLE}\n\n- Transport: $100\n- Lodging: $250\n- Food: $80\n`,
        },
      },
    ],
  };
}
