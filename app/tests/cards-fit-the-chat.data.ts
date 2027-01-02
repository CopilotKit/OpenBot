/**
 * The cards cards-fit-the-chat.fixture.tsx draws and cards-fit-the-chat.test.tsx measures, each with
 * a LARGE, real-shaped fixture: a dozen things where a Bot can give a dozen, long titles where a
 * title can be long. Shared so the test can hold the list to what the app has: every component a
 * gallery file registers (`GALLERY`), and every card file a conversation draws, has one here, or the
 * test fails and names it.
 *
 * `last` is words from the end of what the card was given: once the card is opened whole, they are
 * on screen inside it, so folding never loses anything.
 */

const LONG =
  "Northwind Traders' renewal for the 2027 platform contract, including the revised seat count and the onboarding credits";

const twelve = <T>(make: (n: number) => T): T[] =>
  Array.from({ length: 12 }, (_, index) => make(index + 1));

/** What a Bot asked a gallery component to draw, as its tool call's arguments or render props. */
export const GALLERY_FIXTURES: Record<
  string,
  { props: Record<string, unknown>; last: string }
> = {
  showRecord: {
    props: {
      title: `Invoice 2043: ${LONG}`,
      subtitle: "Raised by Priya Raman for the account team in Seattle",
      status: "Waiting on finance",
      statusTone: "caution",
      fields: twelve((n) => ({
        label: `Line item ${n} description`,
        value:
          n === 12
            ? "Last line: onboarding credits carried over from the 2026 pilot"
            : `${n * 12} seats of the Business plan at $48 a seat, billed yearly from the first of the month after signature`,
      })),
    },
    last: "Last line: onboarding credits carried over",
  },
  showMetrics: {
    props: {
      title: `This month across every region and team, ${LONG}`,
      caption:
        "Compared with the same month last year, before the price change",
      metrics: Array.from({ length: 6 }, (_, index) => ({
        label: `Recurring revenue, region ${index + 1} (all plans)`,
        value: index === 5 ? "$9,412,880" : `$${(index + 1) * 412}k`,
        change: "+12% on last month, the best since the launch",
        changeTone: "positive",
      })),
    },
    last: "$9,412,880",
  },
  showChecklist: {
    props: {
      title: `Before the 1.3 release: ${LONG}`,
      caption: "Everything the release checklist asks for, in order",
      items: twelve((n) => ({
        text:
          n === 12
            ? "Last step: post the release note in every customer channel"
            : `Step ${n}: run the migration rehearsal against the staging copy of the production database and record how long it took`,
        done: n < 5,
        note: "Waiting on the platform team's sign-off from Tuesday's review",
      })),
    },
    last: "Last step: post the release note",
  },
  showNotice: {
    props: {
      title: `Certificate expires in 30 days: ${LONG}`,
      body: "The checkout certificate has an owner now, and this is the first of the new alerts. It renews automatically once approved, but the approval has been waiting on the security review for two weeks and nobody on the rota has picked it up yet.",
      tone: "caution",
      points: twelve((n) =>
        n === 12
          ? "Last point: the old certificate stops working on 9 January"
          : `Point ${n}: the payment pages in region ${n} use this certificate and stop taking cards the moment it lapses`,
      ),
    },
    last: "Last point: the old certificate stops working",
  },
  showBarChart: {
    props: {
      basis: "read",
      title: `Revenue by team, ${LONG}`,
      caption: "Sales leads, and Engineering is closing the gap",
      points: twelve((n) => ({
        label:
          n === 12
            ? "Last team: Partnerships and Alliances"
            : `Team ${n}: Customer Success and Renewals, North America`,
        value: n * 37,
      })),
      sources: [{ title: "The finance team's monthly revenue report" }],
    },
    last: "Last team: Partnerships and Alliances",
  },
  showPieChart: {
    props: {
      basis: "read",
      title: `Where the month went, ${LONG}`,
      points: twelve((n) => ({
        label:
          n === 12
            ? "Last slice: everything else"
            : `Slice ${n}: customer calls and follow-ups`,
        value: 13 - n,
      })),
      sources: [{ title: "Calendar, last 30 days" }],
    },
    last: "Last slice: everything else",
  },
  showLineChart: {
    props: {
      basis: "read",
      title: `Signups by plan, ${LONG}`,
      caption: "Twelve weeks, one release",
      labels: twelve((n) => `Week ${n}`),
      series: [
        { name: "Business plan", values: twelve((n) => n * 40) },
        { name: "Team plan", values: twelve((n) => n * 25) },
        { name: "Free plan, converted", values: twelve((n) => n * 12) },
      ],
      sources: [{ title: "The signups dashboard" }],
    },
    last: "The signups dashboard",
  },
  showAreaChart: {
    props: {
      basis: "read",
      title: `Storage used by every workspace, ${LONG}`,
      caption: "Growing steadily since the migration",
      labels: twelve((n) => `Month ${n}`),
      series: [
        { name: "Documents", values: twelve((n) => n * 3) },
        { name: "Pictures", values: twelve((n) => n * 2) },
      ],
      sources: [{ title: "The storage report" }],
    },
    last: "The storage report",
  },
  showProgress: {
    props: {
      basis: "read",
      title: `Migration to the new runtime, ${LONG}`,
      caption: "Two services left",
      points: twelve((n) => ({
        label:
          n === 12
            ? "Last service: the billing worker"
            : `Service ${n}: the notifications fan-out for every region`,
        value: n * 7,
        target: 100,
      })),
      sources: [{ title: "The migration tracker" }],
    },
    last: "Last service: the billing worker",
  },
  askApproval: {
    props: {
      status: "executing",
      args: {
        title: `Refund this order? ${LONG}`,
        summary:
          "The customer was charged twice for the same order and the second charge has not settled. Refunding it now stops the second charge before it reaches their statement, and tells them by email that it was our mistake.",
        command: "billing refund --order 2043 --amount 128.40 --notify",
        details: twelve((n) => ({
          label: `Detail ${n}`,
          value:
            n === 12
              ? "Last detail: refund goes back to the card ending 4242"
              : `Charge ${n} of $128.40 on 12 March, from the Northwind Traders account's saved card`,
        })),
        approveLabel: "Refund",
      },
      respond: async () => {},
    },
    last: "Last detail: refund goes back",
  },
  askChoice: {
    props: {
      status: "executing",
      args: {
        title: `Which environment should this go to? ${LONG}`,
        summary: "The build is green and nothing else is queued.",
        options: Array.from({ length: 10 }, (_, index) => ({
          id: `option-${index + 1}`,
          label:
            index === 9
              ? "Last option: hold it until Monday"
              : `Region ${index + 1}: production for the customers in that region`,
          description:
            "Live customers, rolled out to a tenth of them first and the rest an hour later",
        })),
      },
      respond: async () => {},
    },
    last: "Last option: hold it until Monday",
  },
  askForm: {
    props: {
      status: "executing",
      args: {
        // The longest title the form takes (120 characters).
        title: `Plan your next project: ${LONG}`.slice(0, 120),
        description: "Provide a few details to help prepare your first draft.",
        fields: Array.from({ length: 8 }, (_, index) => ({
          id: `field${index + 1}`,
          label:
            index === 7
              ? "Last question: what would a good outcome look like?"
              : `Question ${index + 1}: who on your team should be told when it ships?`,
          type: index === 7 ? "textarea" : "text",
          required: index < 3,
          help: "Their names, or the channel the team reads",
        })),
        submitLabel: "Prepare my brief",
      },
      respond: async () => {},
    },
    last: "Last question: what would a good outcome look like?",
  },
  showQuote: {
    props: {
      quote: Array.from(
        { length: 8 },
        () =>
          "Meals under $75 need no receipt. Anything above needs one, and anything above $500 needs your manager before you spend it, in writing, with the reason and the client it was for.",
      )
        .join("\n\n")
        .concat("\n\nLast line: this policy replaces every earlier one."),
      attribution: "the expense policy, section 4, as revised in March",
      context: "Last changed in March, after the audit.",
    },
    last: "Last line: this policy replaces every earlier one.",
  },
  showTable: {
    props: {
      // The longest title the table takes (120 characters).
      title: `Team capacity, ${LONG}`.slice(0, 120),
      caption: "Every team, one shared launch. Hours available this week.",
      columns: ["Team", "Available hours", "Focus", "Lead", "Status"],
      rows: Array.from({ length: 30 }, (_, index) => ({
        cells: [
          index === 29 ? "Last team: Partnerships" : `Team ${index + 1}`,
          (index + 1) * 6,
          "Customer onboarding and the renewal push for the enterprise accounts",
          "Priya Raman",
          "On track",
        ],
      })),
    },
    last: "Last team: Partnerships",
  },
  showActivityReport: {
    props: { report: "refusals", title: `Recent refusals, ${LONG}` },
    last: "Last refusal: the payroll export",
  },
};

/**
 * What the activity report reads for its `refusals` report: twenty refusals, the most the report
 * shows by default being ten and a Bot able to ask for fifty.
 */
export const REFUSALS = {
  rows: Array.from({ length: 20 }, (_, index) => ({
    at: new Date(Date.UTC(2026, 11, 10, 9, index)).toISOString(),
    bot: "sales",
    what: "computer.action_refused",
    reason:
      index === 19
        ? "Last refusal: the payroll export needs an admin's approval first"
        : "The Bot asked to open a site outside the ones its admin allows, and was told no",
  })),
};

/**
 * Every card file a conversation draws, by its path under `components/`, and the words at the end of
 * the large fixture it is drawn with here. A new `*-card.tsx` in these folders fails the test until it
 * is drawn here too.
 */
export const CONVERSATION_CARD_FOLDERS = [
  "tasks-list",
  "channels",
  "decisions",
  "connector-cards",
] as const;

export const CONVERSATION_CARDS: Record<string, { last: string }> = {
  /** What an app answered, drawn as its card (`ConnectorResultCards`), each with a dozen records. */
  "connector-cards/events-card": { last: "Last thing: book the offsite" },
  "connector-cards/emails-card": { last: "Last thing: book the offsite" },
  "connector-cards/messages-card": { last: "Last thing: book the offsite" },
  "connector-cards/files-card": { last: "Last thing: book the offsite" },
  "connector-cards/pages-card": { last: "Last thing: book the offsite" },
  "connector-cards/tasks-card": { last: "Last thing: book the offsite" },
  "connector-cards/contacts-card": { last: "Last thing: book the offsite" },
  "tasks-list/morning-brief-card": { last: "Last thing: book the offsite" },
  "tasks-list/look-card": { last: "Last thing: book the offsite" },
  "decisions/decision-card": { last: "Last answer: hold it until Monday" },
  "decisions/run-paused-card": { last: "Last result: the twelfth invoice" },
  "channels/another-account-card": { last: "Google Calendar" },
  "channels/app-access-card": { last: "Google Calendar" },
  "channels/connect-app-card": { last: "Google Calendar" },
  "channels/generated-image-card": { last: "A tall poster" },
  "channels/own-browser-page-card": { last: "Read a page in your browser" },
  "channels/sent-file-card": { last: "offsite-poster.png" },
  "channels/voice-chat-card": { last: "Last line of the summary" },
  /**
   * An interface a Bot generated (A2UI), drawn by the real transcript in CopilotKit's frame: what a
   * connected AG-UI Bot draws when it draws its own interface.
   */
  "generated-interface": { last: "Last row: the twelfth workstream" },
};

/**
 * The columns a conversation is read in, as wide as its messages and as tall as what shows of it,
 * measured in the real app on 2026-12-11 (Chromium and WebKit agree): a conversation in a 1440 × 900
 * window, under its slim header and over the message box; the Chief of Staff's Chat tab in the same
 * window, under its page header (484 shown); the same tab in a 480 × 900 window (418 shown), which is
 * also about the column beside an open side panel; and a phone-width column (360).
 */
export const COLUMNS = [
  { name: "conversation", width: 800, visible: 660 },
  { name: "chief-of-staff-chat", width: 800, visible: 480 },
  { name: "narrow-window", width: 480, visible: 410 },
  { name: "phone", width: 360, visible: 410 },
] as const;
