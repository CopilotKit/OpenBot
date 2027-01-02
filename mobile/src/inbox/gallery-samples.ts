/**
 * The Inbox the development gallery draws (./inbox-gallery.tsx), as the server sends it: the design's own capture of
 * For review on a phone (Now, then Today, a question to answer, an approval, an item), one saved for Later, and one
 * done today. Free of the app's packages, so a test holds the gallery to the states the design draws.
 */
import type { InboxEntry } from "./inbox-model";

export const GALLERY_DAY = { date: "2026-12-31", timeZone: "America/New_York" };

const sample = (over: Partial<InboxEntry> & { id: string }): InboxEntry => ({
  kind: "item",
  sourceId: over.id,
  state: "needs_you",
  speed: "today",
  rank: 1,
  title: "Something",
  detail: null,
  ask: "",
  bots: [{ id: "b_sales", name: "Sales", avatarSeed: "sales", role: "holder" }],
  taskId: null,
  conversationId: null,
  raisedAt: "2026-12-31T15:51:00.000Z",
  updatedAt: "2026-12-31T15:51:00.000Z",
  doneAt: null,
  ...over,
});

/** The row a link opened, marked in its Bot's finish. */
export const GALLERY_LINKED = "ap_share";
/** The row opened on its card. */
export const GALLERY_OPENED = "i_acme";

export const GALLERY_ENTRIES: readonly InboxEntry[] = [
  sample({
    id: "i_launch",
    speed: "now",
    rank: 1,
    title: "Fix the launch email link",
    bots: [
      {
        id: "b_campaign",
        name: "Campaign Manager",
        avatarSeed: "campaign",
        role: "holder",
      },
    ],
  }),
  sample({
    id: "q_signups",
    kind: "question",
    rank: 2,
    title: "Signups after the pricing launch",
    raisedAt: "2026-12-31T15:42:00.000Z",
    bots: [
      {
        id: "b_growth",
        name: "Growth Analyst",
        avatarSeed: "growth",
        role: "holder",
      },
    ],
  }),
  sample({
    id: GALLERY_LINKED,
    kind: "approval",
    rank: 3,
    title: "Share report with Marketing",
    raisedAt: "2026-12-31T15:18:00.000Z",
    bots: [
      {
        id: "b_research",
        name: "Research",
        avatarSeed: "research",
        finish: "gold",
        role: "holder",
      },
    ],
  }),
  sample({
    id: GALLERY_OPENED,
    rank: 4,
    title:
      "Acme's renewal is due Friday, and the discount they asked for needs your yes",
    detail: "They asked for 12% on a two-year term. Last year's was 8%.",
    raisedAt: "2026-12-31T14:56:00.000Z",
  }),
  sample({
    id: "i_reminders",
    rank: 5,
    title: "Send renewal reminders",
    later: { at: "2026-12-31T16:00:00.000Z" },
  }),
  sample({
    id: "t_done",
    kind: "task",
    state: "done",
    rank: 6,
    title: "Q4 pipeline summary sent to the team",
    doneAt: "2026-12-31T14:02:00.000Z",
  }),
];
