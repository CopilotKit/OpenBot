import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * The organization tools' calls (manage_app_for_org, manage_organization) and the v1 admin tools'
 * new actions (manage_people's lists and cancel_invitation, manage_teams' leave and delete) that
 * settings-tool-cards-organization.fixture.tsx draws in a conversation, with what the server answers
 * for each: a call waiting on the person (an approval whose target carries the tool's preview), a
 * call that ran (the tool's structured output, as the server writes it for the model), a call still
 * running (no answer yet), and a call that was refused (the refusal marker and its sentence).
 *
 * Shared by the page and the tests that serve its approvals, so they say the same thing. The outputs
 * follow the server's output schemas for the organization's apps, its admin, its people and its
 * teams.
 */

export type OrgChange = {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  summary: string;
  changes: { label: string; before: string | null; after: string | null }[];
  affected:
    | string
    | {
        summary: string;
        count: number;
        people: { name: string; email: string; effect?: string }[];
      };
};

export type Scene =
  | "app-requests"
  | "app-switches"
  | "app-off"
  | "components"
  | "org-reads"
  | "org-changes"
  | "org-clear-browser"
  | "org-plan"
  | "people-lists"
  | "teams-more";

export type OrgCall = {
  id: string;
  scene: Scene;
  ask: string;
  tool:
    | "manage_app_for_org"
    | "manage_organization"
    | "manage_people"
    | "manage_teams";
  args: Record<string, unknown>;
  /** The preview while it waits, and the change it made once it ran. A read has none. */
  change?: OrgChange;
  /** The tool's own output fields, once it ran. */
  output?: Record<string, unknown>;
  state: "waiting" | "done" | "refused" | "running";
  /** What the transcript holds as the call's result, if it has one yet. */
  result?: string;
};

const ORGANIZATION = "Northwind Freight";
/** When the requests were filed: two hours before the test runs, so the card says "2 hours ago". */
const TWO_HOURS_AGO = new Date(Date.now() - 2 * 3_600_000).toISOString();
const SAM = { name: "Sam Ortiz", email: "sam.ortiz@northwind.example" };
const PRIYA = { name: "Priya Nair", email: "priya.nair@northwind.example" };
const TOM = { name: "Tom Becker", email: "tom.becker@northwind.example" };
const ALEX = {
  name: "Alexandria Montgomery-Fitzwilliam",
  email: "alexandria.montgomery-fitzwilliam@northwind-freight.example",
};

const GMAIL = {
  id: "composio-gmail",
  title: "Gmail",
  logo: null,
};
const APPS = { label: "Apps", path: "/admin/plugins" };
const GMAIL_PAGE = { label: "Gmail", path: "/admin/plugins/composio-gmail" };

/** The request Sam filed, as the requests list and an approval's result name it. */
const SAM_REQUEST = {
  id: "req_scout_gmail",
  asked: "Give Gmail to Scout",
  app: "Gmail",
  appId: "composio-gmail",
  bot: "Scout",
  kind: "grant",
  requestedBy: "Sam Ortiz",
  mine: false,
  urgent: true,
  note: "Scout needs to read the carrier invoices that land in the billing inbox before Friday's close.",
  createdAt: TWO_HOURS_AGO,
};

const APPROVE: OrgChange = {
  before: { request: SAM_REQUEST.id, status: "pending" },
  after: { request: SAM_REQUEST.id, status: "approved" },
  summary: "Approve: Give Gmail to Scout",
  changes: [
    { label: "Give Gmail to Scout", before: "Waiting", after: "Approved" },
    // The level approving sets, as the server adds it where Bot Admin is offered.
    {
      label: "Changes Scout makes with Gmail",
      before: null,
      after: "Ask first",
    },
  ],
  affected: {
    summary: "Sam Ortiz gets what they asked for, right away.",
    count: 1,
    people: [{ ...SAM, effect: "gains" }],
  },
};

const EVERY_BOT: OrgChange = {
  before: { app: GMAIL.id, everyBot: false },
  after: { app: GMAIL.id, everyBot: true },
  summary: "Give Gmail to every Bot",
  changes: [{ label: "Every Bot", before: "Off", after: "On" }],
  affected:
    "Every Bot in Northwind Freight, Bots made later included, gets every Gmail action. What changes something still asks first.",
};

const OWNER_GRANTS: OrgChange = {
  before: { app: GMAIL.id, ownerGrants: null },
  after: { app: GMAIL.id, ownerGrants: "any" },
  summary: "Let Bot owners give Gmail to their own Bots",
  changes: [
    {
      label: "Bot owners can give it to their Bots",
      before: "Default (Off)",
      after: "On",
    },
  ],
  affected: "Everyone in Northwind Freight who owns a Bot can give it Gmail.",
};

const ACCOUNT_MODE: OrgChange = {
  before: { app: GMAIL.id, accountMode: "personal" },
  after: { app: GMAIL.id, accountMode: "shared" },
  summary: "Make Gmail use one shared account",
  changes: [
    {
      label: "Whose account",
      before: "Each person's own",
      after: "One shared account",
    },
  ],
  affected:
    "3 people's own accounts are disconnected. Every Bot with Gmail acts as the shared account once it's connected on the app's card.",
};

const TEAM_GRANTS: OrgChange = {
  before: { app: GMAIL.id, teams: [] },
  after: { app: GMAIL.id, teams: ["team_ops"] },
  summary: "Give Gmail to Ops",
  changes: [{ label: "Teams", before: "No team", after: "Ops" }],
  affected: "People in Ops can be given Gmail for their Bots.",
};

const LOSING = {
  names: [
    "Scout",
    "Billing Reconciler",
    "Carrier Desk",
    "Dispatch Planner for the Rotterdam and Hamburg lanes",
  ],
  count: 6,
};

const TURN_OFF: OrgChange = {
  // The Bots ride in the preview's machine values, where the approval card can name them.
  before: { app: GMAIL.id, on: true, bots: LOSING },
  after: { app: GMAIL.id, on: false },
  summary: "Turn Gmail off for everyone",
  changes: [{ label: "On for everyone", before: "On", after: "Off" }],
  affected: {
    summary:
      "Everyone in Northwind Freight loses Gmail: nobody can connect it, everybody's connection to it ends, and 6 Bots lose its tools. These people own those Bots.",
    count: 3,
    people: [
      { ...SAM, effect: "loses" },
      { ...PRIYA, effect: "loses" },
      { ...ALEX, effect: "loses" },
    ],
  },
};

const WEATHER = {
  name: "custom_weather",
  title: "Weather",
  kind: "playground",
  published: false,
  hasUnpublishedChanges: true,
  withheldFrom: 1,
};

const CODE = {
  html: '<div class="weather">\n  <h2 id="city"></h2>\n  <p class="temp"><span id="temp"></span>°</p>\n  <ul id="days"></ul>\n</div>',
  css: ".weather { font-family: system-ui; padding: 12px; border-radius: 10px; background: linear-gradient(180deg, #e0f2fe 0%, #ffffff 100%); }\n.temp { font-size: 32px; margin: 0; }\n#days { display: flex; gap: 8px; list-style: none; padding: 0; }",
  javascript:
    "const args = window.__args;\ndocument.getElementById('city').textContent = args.city;\ndocument.getElementById('temp').textContent = Math.round(args.temperature);\nfor (const day of args.days) {\n  const li = document.createElement('li');\n  li.textContent = day.name + ': ' + day.high + '° / ' + day.low + '°';\n  document.getElementById('days').appendChild(li);\n}\nfetch('https://api.weather.example/v1/forecast?city=' + encodeURIComponent(args.city)).then((response) => response.json());",
};

const PUBLISH: OrgChange = {
  before: { component: WEATHER.name, published: false, revision: null },
  after: { component: WEATHER.name, published: true, code: CODE },
  summary: "Publish Weather",
  changes: [
    { label: "Published", before: "No", after: "Yes" },
    { label: "HTML", before: null, after: CODE.html },
    { label: "CSS", before: null, after: CODE.css },
    { label: "JavaScript", before: null, after: CODE.javascript },
  ],
  affected:
    "Everyone whose Bots display it: every Bot in Northwind Freight but 1 Bot held back can put this code in front of the people it talks to.",
};

const SAVE: OrgChange = {
  before: { component: null, draft: null },
  after: {
    component: "custom_shipment_eta",
    title: "Shipment ETA",
    description: "Show a shipment's ETA with its lane and status.",
    code: {
      html: '<div class="eta"><strong id="lane"></strong> <span id="eta"></span></div>',
      css: ".eta { display: flex; gap: 6px; }",
      javascript: "",
    },
  },
  summary: "Save a new component, Shipment ETA, as a draft",
  changes: [
    { label: "Title", before: null, after: "Shipment ETA" },
    {
      label: "What the model is told about it",
      before: null,
      after: "Show a shipment's ETA with its lane and status.",
    },
    {
      label: "HTML",
      before: null,
      after:
        '<div class="eta"><strong id="lane"></strong> <span id="eta"></span></div>',
    },
    { label: "CSS", before: null, after: ".eta { display: flex; gap: 6px; }" },
  ],
  affected: "Nobody yet. Only admins see a draft until it's published.",
};

const COMPONENT_BOTS: OrgChange = {
  before: { component: WEATHER.name, bot: "scout", allowed: false },
  after: { component: WEATHER.name, bot: "scout", allowed: true },
  summary: "Let Scout display Weather",
  changes: [{ label: "Scout can display it", before: "No", after: "Yes" }],
  affected: "Everyone who talks to Scout, once Weather is published.",
};

const RENAME: OrgChange = {
  before: { name: ORGANIZATION },
  after: { name: "Northwind Freight Lines" },
  summary: "Rename Northwind Freight to Northwind Freight Lines",
  changes: [
    { label: "Name", before: ORGANIZATION, after: "Northwind Freight Lines" },
  ],
  affected: "Everyone in Northwind Freight sees the new name.",
};

const DEFAULT_AI: OrgChange = {
  before: { defaultConnection: "conn_openai" },
  after: { defaultConnection: "conn_anthropic" },
  summary: "Make Anthropic · claude-sonnet-4-5 the organization's default AI",
  changes: [
    {
      label: "Default AI",
      before: "OpenAI · gpt-5.5",
      after: "Anthropic · claude-sonnet-4-5",
    },
  ],
  affected:
    "Everyone in Northwind Freight: Bots run on it whenever nobody picked a model, and what they use is billed to it.",
};

const REVOKE: OrgChange = {
  before: { key: "cred_openai", revoked: false },
  after: { key: "cred_openai", revoked: true },
  summary: "Revoke the key OpenAI · default",
  changes: [{ label: "OpenAI · default", before: "In use", after: "Revoked" }],
  affected:
    "Everyone in Northwind Freight: Bots that run on this key stop answering until another key is added. It can't be undone.",
};

/** An admin clearing one Bot's browser on a person's computer: the Bot, and the person it's for. */
const CLEAR_BROWSER: OrgChange = {
  before: { computer: "person:sam", botId: "bot-scout", signedIn: true },
  after: { computer: "person:sam", botId: "bot-scout", signedIn: false },
  summary: "Clear Scout's browser on Sam Ortiz's computer",
  changes: [
    {
      label: "Scout's browser, for Sam Ortiz",
      before: "Signed in to its sites",
      after: "Signed out of every site",
    },
  ],
  affected: {
    summary:
      "Scout signs in again the next time it needs a site for Sam Ortiz.",
    count: 1,
    people: [{ ...SAM, effect: "changes" }],
  },
};

const RESET: OrgChange = {
  before: { computer: "person:sam", running: true },
  after: { computer: "person:sam", reset: true },
  summary: "Reset Sam Ortiz's computer",
  changes: [
    {
      label: "Sam Ortiz's computer",
      before: "Running",
      after: "Reset to a fresh start",
    },
  ],
  affected: {
    summary:
      "Sam Ortiz loses what was open on it, and any work in progress there stops. It can't be undone.",
    count: 1,
    people: [{ ...SAM, effect: "changes" }],
  },
};

const STOP: OrgChange = {
  before: { person: "priya" },
  after: { person: "priya", computersStopped: true },
  summary: "Stop Priya Nair's computers",
  changes: [
    { label: "Priya Nair's computers", before: "Running", after: "Stopped" },
  ],
  affected: {
    summary:
      "Priya Nair's Bots stop what they were doing on them. They start again when next needed.",
    count: 1,
    people: [{ ...PRIYA, effect: "changes" }],
  },
};

const CANCEL_PLAN: OrgChange = {
  before: { planRenews: true },
  after: { planRenews: false },
  summary: "Cancel Northwind Freight's plan",
  changes: [
    {
      label: "Plan",
      before: "Renews every month",
      after: "Ends on January 28, 2099",
    },
  ],
  affected:
    "Everyone in Northwind Freight keeps their Bots running until then. After that, people with free Bot runs left can use those. Nothing is deleted and nothing is refunded. Seats added this month are billed on one last invoice.",
};

const KEEP_PLAN: OrgChange = {
  before: { planRenews: false },
  after: { planRenews: true },
  summary: "Keep Northwind Freight's plan",
  changes: [
    {
      label: "Plan",
      before: "Ends on January 28, 2099",
      after: "Renews every month",
    },
  ],
  affected:
    "Everyone in Northwind Freight keeps their Bots running, and the plan is billed every month as before.",
};

const CANCEL: OrgChange = {
  before: {
    invitation: "inv_4f2c91",
    email: "lena.koch@northwind.example",
    role: "member",
  },
  after: { invitation: null },
  summary: "Cancel the invitation to lena.koch@northwind.example",
  changes: [
    { label: "Invitation", before: "Member of Northwind Freight", after: null },
  ],
  affected: {
    summary: "lena.koch@northwind.example can't join with it any more.",
    count: 1,
    people: [
      {
        name: "lena.koch@northwind.example",
        email: "lena.koch@northwind.example",
        effect: "loses",
      },
    ],
  },
};

const DELETE_TEAM: OrgChange = {
  before: { team: "team_emea", name: "Sales EMEA", memberCount: 3 },
  after: { team: null },
  summary: "Delete the team Sales EMEA",
  changes: [{ label: "Team", before: "Sales EMEA", after: null }],
  affected: {
    summary:
      "Everyone in Sales EMEA (3 people) loses what the team was given, such as its Bots. They stay in the organization. It can't be undone.",
    count: 3,
    people: [
      { ...PRIYA, effect: "loses" },
      { ...SAM, effect: "loses" },
      { ...ALEX, effect: "loses" },
    ],
  },
};

const LEAVE: OrgChange = {
  before: { team: "team_sales", person: "tom", role: "member" },
  after: { team: "team_sales", person: "tom", role: null },
  summary: "Leave Sales",
  changes: [{ label: "You", before: "Member", after: null }],
  affected: {
    summary: "You lose what Sales was given, such as its Bots.",
    count: 1,
    people: [{ ...TOM, effect: "leaves" }],
  },
};

/** A call that ran: its output, and its change merged in, as the server writes it. */
const ran = (call: Omit<OrgCall, "state" | "result">): OrgCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...(call.change ?? {}) }),
});

const waiting = (call: Omit<OrgCall, "state" | "result">): OrgCall => ({
  ...call,
  state: "waiting",
});

const refused = (
  call: Omit<OrgCall, "state" | "result">,
  reason: string,
): OrgCall => ({ ...call, state: "refused", result: `Refused. ${reason}` });

const base = (kind: "app_for_org" | "organization", action: string) => ({
  kind,
  action,
  organization: ORGANIZATION,
});

export const ORG_CALLS: OrgCall[] = [
  // Apps' requests: the list, one approved after asking, and one an admin can't dismiss twice.
  ran({
    id: "call-requests",
    scene: "app-requests",
    ask: "What app requests are waiting?",
    tool: "manage_app_for_org",
    args: { action: "requests" },
    output: {
      ...base("app_for_org", "requests"),
      requests: [
        SAM_REQUEST,
        {
          id: "req_notion",
          asked: "Turn on Notion for Research Assistant",
          app: "Notion",
          appId: "notion",
          bot: "Research Assistant",
          kind: "enable",
          requestedBy: "priya.nair@northwind.example",
          mine: false,
          urgent: false,
          note: null,
          createdAt: TWO_HOURS_AGO,
        },
        {
          // From a server before requests said when: drawn without the time.
          id: "req_calendar",
          asked: "Connect the shared Google Calendar account",
          app: "Google Calendar",
          appId: "composio-googlecalendar",
          bot: null,
          kind: "connect_shared",
          requestedBy: "You",
          mine: true,
          urgent: false,
          note: "For the dispatch board.",
        },
      ],
      screens: [APPS],
    },
  }),
  waiting({
    id: "call-approve-waiting",
    scene: "app-requests",
    ask: "Approve Sam's Gmail request.",
    tool: "manage_app_for_org",
    args: { action: "approve_request", requestId: SAM_REQUEST.id },
    change: APPROVE,
  }),
  ran({
    id: "call-approve-done",
    scene: "app-requests",
    ask: "Allowed.",
    tool: "manage_app_for_org",
    args: { action: "approve_request", requestId: SAM_REQUEST.id },
    change: APPROVE,
    output: {
      ...base("app_for_org", "approve_request"),
      requests: [SAM_REQUEST],
      screens: [APPS],
    },
  }),
  refused(
    {
      id: "call-dismiss-refused",
      scene: "app-requests",
      ask: "Dismiss the Notion request.",
      tool: "manage_app_for_org",
      args: { action: "dismiss_request", requestId: "req_gone" },
    },
    "That request isn't waiting any more. It was answered or withdrawn.",
  ),

  // An app's switches, as its Admin page draws them.
  waiting({
    id: "call-every-bot-waiting",
    scene: "app-switches",
    ask: "Give Gmail to every Bot.",
    tool: "manage_app_for_org",
    args: { action: "every_bot", app: "Gmail", value: "on" },
    change: EVERY_BOT,
  }),
  ran({
    id: "call-every-bot-done",
    scene: "app-switches",
    ask: "Yes.",
    tool: "manage_app_for_org",
    args: { action: "every_bot", app: "Gmail", value: "on" },
    change: EVERY_BOT,
    output: {
      ...base("app_for_org", "every_bot"),
      app: GMAIL,
      screens: [GMAIL_PAGE],
    },
  }),
  ran({
    id: "call-owner-grants-done",
    scene: "app-switches",
    ask: "Let people give Gmail to their own Bots.",
    tool: "manage_app_for_org",
    args: { action: "owner_grants", app: "Gmail", value: "any" },
    change: OWNER_GRANTS,
    output: {
      ...base("app_for_org", "owner_grants"),
      app: GMAIL,
      screens: [GMAIL_PAGE],
    },
  }),
  ran({
    id: "call-account-mode-done",
    scene: "app-switches",
    ask: "Make Gmail one shared account.",
    tool: "manage_app_for_org",
    args: { action: "account_mode", app: "Gmail", value: "shared" },
    change: ACCOUNT_MODE,
    output: {
      ...base("app_for_org", "account_mode"),
      app: GMAIL,
      screens: [GMAIL_PAGE],
    },
  }),
  ran({
    id: "call-team-grants-done",
    scene: "app-switches",
    ask: "Give Gmail to Ops.",
    tool: "manage_app_for_org",
    args: { action: "team_grants", app: "Gmail", teams: ["Ops"] },
    change: TEAM_GRANTS,
    output: {
      ...base("app_for_org", "team_grants"),
      app: GMAIL,
      teams: ["Ops"],
      screens: [GMAIL_PAGE],
    },
  }),

  // Turning an app off for everyone.
  waiting({
    id: "call-turn-off-waiting",
    scene: "app-off",
    ask: "Turn Gmail off.",
    tool: "manage_app_for_org",
    args: { action: "turn_off", app: "Gmail" },
    change: TURN_OFF,
  }),
  ran({
    id: "call-turn-off-done",
    scene: "app-off",
    ask: "Yes, turn it off.",
    tool: "manage_app_for_org",
    args: { action: "turn_off", app: "Gmail" },
    change: TURN_OFF,
    output: {
      ...base("app_for_org", "turn_off"),
      app: GMAIL,
      bots: LOSING,
      screens: [APPS],
    },
  }),

  // UI components: the list, a Bot allowed, the code published and a draft saved.
  ran({
    id: "call-components",
    scene: "components",
    ask: "Which UI components do we have?",
    tool: "manage_app_for_org",
    args: { action: "components" },
    output: {
      ...base("app_for_org", "components"),
      components: [
        { ...WEATHER },
        {
          name: "refund_card",
          title: "Refund card",
          kind: "builtin",
          published: true,
          hasUnpublishedChanges: true,
          withheldFrom: 0,
        },
        {
          name: "custom_lane_map",
          title: "Lane map for every carrier we ship with across Europe",
          kind: "playground",
          published: true,
          hasUnpublishedChanges: false,
          withheldFrom: 3,
        },
      ],
      screens: [{ label: "UI components", path: "/admin/components" }],
    },
  }),
  ran({
    id: "call-component-bots-done",
    scene: "components",
    ask: "Let Scout show the weather card.",
    tool: "manage_app_for_org",
    args: {
      action: "component_bots",
      component: "Weather",
      bot: "Scout",
      value: "allow",
    },
    change: COMPONENT_BOTS,
    output: {
      ...base("app_for_org", "component_bots"),
      component: { ...WEATHER, withheldFrom: 0 },
      screens: [{ label: "Weather", path: "/admin/components/custom_weather" }],
    },
  }),
  waiting({
    id: "call-publish-waiting",
    scene: "components",
    ask: "Publish Weather.",
    tool: "manage_app_for_org",
    args: {
      action: "publish_component",
      component: "Weather",
      value: "publish",
    },
    change: PUBLISH,
  }),
  ran({
    id: "call-publish-done",
    scene: "components",
    ask: "Allowed.",
    tool: "manage_app_for_org",
    args: {
      action: "publish_component",
      component: "Weather",
      value: "publish",
    },
    change: PUBLISH,
    output: {
      ...base("app_for_org", "publish_component"),
      component: WEATHER,
      code: CODE,
      screens: [{ label: "Weather", path: "/admin/components/custom_weather" }],
    },
  }),
  ran({
    id: "call-save-done",
    scene: "components",
    ask: "Save a Shipment ETA component as a draft.",
    tool: "manage_app_for_org",
    args: {
      action: "save_component",
      component: "Shipment ETA",
      draft: { description: "Show a shipment's ETA with its lane and status." },
    },
    change: SAVE,
    output: {
      ...base("app_for_org", "save_component"),
      component: {
        name: "custom_shipment_eta",
        title: "Shipment ETA",
        kind: "playground",
        published: false,
        hasUnpublishedChanges: true,
        withheldFrom: 0,
      },
      code: (SAVE.after as { code: unknown }).code,
      screens: [
        {
          label: "Shipment ETA",
          path: "/admin/components/custom_shipment_eta",
        },
      ],
    },
  }),

  // The organization's own lists.
  ran({
    id: "call-ai-connections",
    scene: "org-reads",
    ask: "Which AIs are connected?",
    tool: "manage_organization",
    args: { action: "ai_connections" },
    output: {
      ...base("organization", "ai_connections"),
      connections: [
        {
          id: "conn_openai",
          label: "OpenAI · gpt-5.5",
          provider: "openai",
          isDefault: true,
          ready: true,
        },
        {
          // From a server before rows named their provider: its mark is read from the label.
          id: "conn_anthropic",
          label: "Anthropic · claude-sonnet-4-5",
          isDefault: false,
          ready: true,
        },
        {
          id: "conn_own",
          label:
            "Your own server · llama-3.3-70b · models.northwind-freight.internal",
          provider: "openai-compatible",
          isDefault: false,
          ready: false,
        },
      ],
      screens: [{ label: "AI providers", path: "/admin/providers" }],
    },
  }),
  ran({
    id: "call-keys",
    scene: "org-reads",
    ask: "What keys do we have?",
    tool: "manage_organization",
    args: { action: "keys" },
    output: {
      ...base("organization", "keys"),
      keys: [
        {
          id: "cred_openai",
          label: "OpenAI · default",
          kind: "model",
          revoked: false,
        },
        {
          id: "cred_github",
          label: "GitHub · deploy-bot",
          kind: "app_token",
          revoked: true,
        },
      ],
      screens: [{ label: "Vault", path: "/admin/credentials" }],
    },
  }),
  ran({
    id: "call-computers",
    scene: "org-reads",
    ask: "Which computers are running?",
    tool: "manage_organization",
    args: { action: "computers" },
    output: {
      ...base("organization", "computers"),
      computers: [
        {
          id: "person:sam",
          label: "Sam Ortiz's computer",
          running: true,
          updateAvailable: true,
        },
        {
          id: "person:alex/dispatch",
          label:
            "Alexandria Montgomery-Fitzwilliam's seat for Dispatch Planner",
          running: false,
          updateAvailable: false,
        },
        {
          id: "bot:scout",
          label: "Scout's computer",
          running: true,
          updateAvailable: false,
          activity: {
            state: "working",
            since: TWO_HOURS_AGO,
            conversation: null,
          },
        },
      ],
      screens: [{ label: "Computers", path: "/admin/computers" }],
    },
  }),
  ran({
    id: "call-setup",
    scene: "org-reads",
    ask: "Is OpenBot set up?",
    tool: "manage_organization",
    args: { action: "setup_check" },
    output: {
      ...base("organization", "setup_check"),
      setup: [
        {
          id: "model",
          title: "AI model",
          status: "ready",
          required: true,
          detail: "Bots answer with OpenAI · gpt-5.5.",
          fix: null,
        },
        {
          id: "apps",
          title: "Apps",
          status: "needs_setup",
          required: false,
          detail:
            "Bots can't use Gmail, Slack and other apps until an app key is added.",
          fix: { label: "Apps", path: "/admin/plugins" },
        },
        {
          id: "computer",
          title: "Computers for Bots",
          status: "not_checked",
          required: false,
          detail: "Computers are set up, but nobody has checked them yet.",
          fix: null,
        },
      ],
      screens: [{ label: "Setup", path: "/settings/setup" }],
    },
  }),

  // Changes to the organization itself.
  ran({
    id: "call-rename-done",
    scene: "org-changes",
    ask: "Rename us to Northwind Freight Lines.",
    tool: "manage_organization",
    args: { action: "rename", name: "Northwind Freight Lines" },
    change: RENAME,
    output: {
      ...base("organization", "rename"),
      note: "On OpenBot Cloud the sign-in page keeps showing the old name for now. Everywhere in OpenBot shows the new one.",
      screens: [
        { label: "Organization settings", path: "/settings/organization" },
      ],
    },
  }),
  waiting({
    id: "call-default-ai-waiting",
    scene: "org-changes",
    ask: "Make Claude the default.",
    tool: "manage_organization",
    args: { action: "default_ai", connection: "Anthropic" },
    change: DEFAULT_AI,
  }),
  waiting({
    id: "call-revoke-waiting",
    scene: "org-changes",
    ask: "Revoke the OpenAI key.",
    tool: "manage_organization",
    args: { action: "revoke_key", key: "OpenAI · default" },
    change: REVOKE,
  }),
  ran({
    id: "call-revoke-done",
    scene: "org-changes",
    ask: "Allowed.",
    tool: "manage_organization",
    args: { action: "revoke_key", key: "OpenAI · default" },
    change: REVOKE,
    output: {
      ...base("organization", "revoke_key"),
      screens: [{ label: "Vault", path: "/admin/credentials" }],
    },
  }),
  ran({
    id: "call-reset-done",
    scene: "org-changes",
    ask: "Reset Sam's computer.",
    tool: "manage_organization",
    args: { action: "reset_computer", computer: "Sam Ortiz" },
    change: RESET,
    output: {
      ...base("organization", "reset_computer"),
      computers: [
        {
          id: "person:sam",
          label: "Sam Ortiz's computer",
          running: true,
          updateAvailable: true,
        },
      ],
      screens: [{ label: "Computers", path: "/admin/computers" }],
    },
  }),
  ran({
    id: "call-stop-done",
    scene: "org-changes",
    ask: "Stop Priya's computers.",
    tool: "manage_organization",
    args: { action: "stop_person_computers", person: "Priya" },
    change: STOP,
    output: {
      ...base("organization", "stop_person_computers"),
      screens: [{ label: "People", path: "/admin/people" }],
    },
  }),
  {
    id: "call-update-running",
    scene: "org-changes",
    ask: "Update Scout's computer.",
    tool: "manage_organization",
    args: { action: "update_computer", computer: "Scout" },
    state: "running",
  },

  // An admin clearing one Bot's browser: asked every time, then made.
  waiting({
    id: "call-clear-browser-waiting",
    scene: "org-clear-browser",
    ask: "Sign Scout out of everything on Sam's computer.",
    tool: "manage_organization",
    args: {
      action: "clear_browser",
      computer: "person:sam",
      botId: "bot-scout",
    },
    change: CLEAR_BROWSER,
  }),
  ran({
    id: "call-clear-browser-done",
    scene: "org-clear-browser",
    ask: "Allowed.",
    tool: "manage_organization",
    args: {
      action: "clear_browser",
      computer: "person:sam",
      botId: "bot-scout",
    },
    change: CLEAR_BROWSER,
    output: {
      ...base("organization", "clear_browser"),
      screens: [{ label: "Computers", path: "/admin/computers" }],
    },
  }),

  // The organization's plan: its invoices, canceling it and keeping it.
  ran({
    id: "call-invoices",
    scene: "org-plan",
    ask: "What have we been billed?",
    tool: "manage_organization",
    args: { action: "invoices" },
    output: {
      ...base("organization", "invoices"),
      invoices: [
        {
          id: "in_dec",
          issuedAt: "2026-12-28T12:00:00.000Z",
          total: "$1,088.75",
          status: "unpaid",
        },
        {
          id: "in_nov",
          issuedAt: "2026-11-28T12:00:00.000Z",
          total: "$10.88",
          status: "paid",
        },
        {
          id: "in_oct",
          issuedAt: "2026-10-28T12:00:00.000Z",
          total: "$16.32",
          status: "partially_refunded",
          refunded: "$5.44",
        },
      ],
      screens: [
        { label: "Organization settings", path: "/settings/organization" },
      ],
    },
  }),
  waiting({
    id: "call-cancel-plan-waiting",
    scene: "org-plan",
    ask: "Cancel our plan.",
    tool: "manage_organization",
    args: { action: "cancel_plan" },
    change: CANCEL_PLAN,
  }),
  ran({
    id: "call-cancel-plan-done",
    scene: "org-plan",
    ask: "Allowed.",
    tool: "manage_organization",
    args: { action: "cancel_plan" },
    change: CANCEL_PLAN,
    output: {
      ...base("organization", "cancel_plan"),
      planEndsAt: "2099-01-28T12:00:00.000Z",
      screens: [
        { label: "Organization settings", path: "/settings/organization" },
      ],
    },
  }),
  ran({
    id: "call-keep-plan-done",
    scene: "org-plan",
    ask: "Actually, keep it.",
    tool: "manage_organization",
    args: { action: "keep_plan" },
    change: KEEP_PLAN,
    output: {
      ...base("organization", "keep_plan"),
      screens: [
        { label: "Organization settings", path: "/settings/organization" },
      ],
    },
  }),

  // manage_people's lists and canceling an invitation.
  ran({
    id: "call-members",
    scene: "people-lists",
    ask: "Who's in the organization named Sam?",
    tool: "manage_people",
    args: { action: "list_members", search: "sa" },
    output: {
      kind: "people",
      action: "list_members",
      organization: ORGANIZATION,
      search: "sa",
      members: [
        { name: SAM.name, email: SAM.email, role: "admin" },
        {
          name: "Sasha Alexandrova-Whitcombe",
          email: "sasha.alexandrova-whitcombe@northwind-freight.example",
          role: "member",
        },
        {
          name: "Dana Whitfield",
          email: "dana.whitfield@northwind.example",
          role: "owner",
        },
      ],
      nextCursor: "eyJsIjoibWVtYmVycyJ9",
      screens: [
        { label: "Organization settings", path: "/settings/organization" },
      ],
    },
  }),
  ran({
    id: "call-invitations",
    scene: "people-lists",
    ask: "Which invitations are still out?",
    tool: "manage_people",
    args: { action: "list_invitations" },
    output: {
      kind: "people",
      action: "list_invitations",
      organization: ORGANIZATION,
      search: null,
      invitations: [
        {
          email: "lena.koch@northwind.example",
          role: "member",
          status: "pending",
          invitedBy: "Dana Whitfield",
          // Five days out from whenever the test runs, as a fresh invitation is.
          expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
        },
        {
          email: "maximilian.oberhausen-vandenberg@carrier-partners.example",
          role: "admin",
          status: "expired",
          invitedBy: "Sam Ortiz",
          expiresAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      nextCursor: null,
      screens: [
        { label: "Organization settings", path: "/settings/organization" },
      ],
    },
  }),
  waiting({
    id: "call-cancel-waiting",
    scene: "people-lists",
    ask: "Cancel Lena's invitation.",
    tool: "manage_people",
    args: { action: "cancel_invitation", email: "lena.koch@northwind.example" },
    change: CANCEL,
  }),
  ran({
    id: "call-cancel-done",
    scene: "people-lists",
    ask: "Yes.",
    tool: "manage_people",
    args: { action: "cancel_invitation", email: "lena.koch@northwind.example" },
    change: CANCEL,
    output: {
      kind: "people",
      action: "cancel_invitation",
      organization: ORGANIZATION,
      person: {
        name: "lena.koch@northwind.example",
        email: "lena.koch@northwind.example",
        role: null,
      },
      screens: [
        { label: "Organization settings", path: "/settings/organization" },
      ],
    },
  }),

  // manage_teams' delete and leave.
  waiting({
    id: "call-delete-waiting",
    scene: "teams-more",
    ask: "Delete Sales EMEA.",
    tool: "manage_teams",
    args: { action: "delete", team: "Sales EMEA" },
    change: DELETE_TEAM,
  }),
  ran({
    id: "call-delete-done",
    scene: "teams-more",
    ask: "Allowed.",
    tool: "manage_teams",
    args: { action: "delete", team: "Sales EMEA" },
    change: DELETE_TEAM,
    output: {
      kind: "teams",
      action: "delete",
      organization: ORGANIZATION,
      team: {
        id: "team_emea",
        name: "Sales EMEA",
        parent: "Sales",
        memberCount: 0,
      },
      screens: [{ label: "Teams", path: "/admin/teams" }],
    },
  }),
  ran({
    id: "call-leave-done",
    scene: "teams-more",
    ask: "Take me out of Sales.",
    tool: "manage_teams",
    args: { action: "leave", team: "Sales" },
    change: LEAVE,
    output: {
      kind: "teams",
      action: "leave",
      organization: ORGANIZATION,
      team: { id: "team_sales", name: "Sales", parent: null, memberCount: 4 },
      screens: [{ label: "Sales", path: "/admin/teams/team_sales" }],
    },
  }),
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function orgWaitingRequests(): unknown[] {
  return ORG_CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-06T10:00:00.000Z",
    action: {
      botId: "ops-bot",
      toolRef: `openbot-settings/${call.tool}`,
      effect: "write",
      scope: "openbot-settings",
      threadId: `thread-${call.scene}`,
      toolCallId: call.id,
      args: call.args,
      target: { change: call.change },
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: "Changing your organization always asks you first.",
        closed: true,
      },
    },
  }));
}
