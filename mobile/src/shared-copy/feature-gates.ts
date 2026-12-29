/**
 * Written by scripts/generate-mobile-shared.ts from shared/feature-gates.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * ONE RULE FOR EVERY FEATURE THAT CAN BE MISSING: what state it is in for a person, and what to say
 * about it. The web app reads it from here, OpenBot Mobile from its copy (`bun run mobile:shared`).
 *
 * A feature is in one of three states:
 *
 * - not set up here: the service or configuration it needs isn't where OpenBot runs (the deployment
 *   answer's `notSetUp`). No admin's switch turns it on, so nobody is sent to an admin for it. On
 *   OpenBot Cloud (`setUpBy: openbot`) nobody in the organization can set it up either, so nobody is
 *   shown a way to. Elsewhere whoever runs OpenBot is taken to Setup, where Setup says how.
 * - turned off: set up here, but an admin turned the person's permission switch off. A member is
 *   told an admin turned it off; an admin is taken to the switch.
 * - on.
 *
 * Every screen used to word its own unavailable state, and "not set up here" read "An admin has to
 * turn on Slack and Teams first" even on OpenBot Cloud, where no admin can. A new gate is added
 * here, never worded on its own screen: app/tests/feature-gates.test.ts holds every gate the API
 * names to all three states, and fails on a feature the API names that isn't here.
 *
 * Imports nothing: OpenBot Mobile copies it word for word.
 */

/** Every feature the deployment answer's `notSetUp` can name (api/openapi.yaml, FeaturesNotSetUp). */
export const GATE_IDS = [
  "slack",
  "teams",
  "sms",
  "email",
  "computers",
  "appDirectory",
  "artifacts",
] as const;

export type GateId = (typeof GATE_IDS)[number];

export type Gate = {
  /** What the feature is called at the start of a sentence. */
  subject: string;
  /** And in the middle of one. */
  name: string;
  /** Whether it takes "aren't" (text messages) or "isn't". */
  plural: boolean;
  /** The person's permission switch (a capability) that turns it off, where an admin has one. */
  switch: "slackTeams" | null;
  /**
   * Where Settings, Setup has a row that says how to set it up: on every OpenBot, only on a team's
   * (OpenBot Desktop's Setup has no Slack and Teams row: its one person has nowhere to set them),
   * or nowhere.
   */
  setupRow: "always" | "team" | null;
};

export const GATES: Record<GateId, Gate> = {
  slack: {
    subject: "Slack",
    name: "Slack",
    plural: false,
    switch: "slackTeams",
    setupRow: "team",
  },
  teams: {
    subject: "Microsoft Teams",
    name: "Microsoft Teams",
    plural: false,
    switch: "slackTeams",
    setupRow: "team",
  },
  sms: {
    subject: "Text messages",
    name: "text messages",
    plural: true,
    switch: null,
    setupRow: null,
  },
  email: {
    subject: "Email",
    name: "email",
    plural: false,
    switch: null,
    setupRow: null,
  },
  computers: {
    subject: "A computer for Bots",
    name: "a computer for Bots",
    plural: false,
    switch: null,
    setupRow: "always",
  },
  appDirectory: {
    subject: "Connecting accounts",
    name: "connecting accounts",
    plural: false,
    switch: null,
    setupRow: "always",
  },
  artifacts: {
    subject: "Keeping artifacts",
    name: "keeping artifacts",
    plural: false,
    switch: null,
    setupRow: null,
  },
};

export type GateState =
  | { kind: "notSetUp"; setUpBy: "admin" | "openbot" }
  | { kind: "turnedOff" }
  | { kind: "on" };

export type GateInputs = {
  /** What the deployment answer says, as the API gives it. */
  deployment?: {
    notSetUp?: { features: string[]; setUpBy: string };
    hostedSignIn?: boolean;
  };
  /**
   * Whether the feature is set up, read where the app read it before `notSetUp` (the notification
   * transports, `botComputers`, and the rest), for a server too old to say. Undefined is not known,
   * read as set up, so nothing is said to be missing that isn't.
   */
  before?: boolean;
  /** The person's own permission switch for the gate, where it has one and it has been read. */
  switchOn?: boolean;
};

/**
 * Who sets up what this OpenBot lacks: `openbot` on OpenBot Cloud, where nobody in an organization
 * can, `admin` everywhere else. An older server doesn't say: OpenBot Cloud is the one whose people
 * sign in through it.
 */
export function setUpByOf(
  deployment: GateInputs["deployment"],
): "admin" | "openbot" {
  const said = deployment?.notSetUp
    ? deployment.notSetUp.setUpBy === "openbot"
    : deployment?.hostedSignIn === true;
  return said ? "openbot" : "admin";
}

export function gateState(id: GateId, inputs: GateInputs): GateState {
  const notSetUp = inputs.deployment?.notSetUp;
  const setUp = notSetUp
    ? !notSetUp.features.includes(id)
    : (inputs.before ?? true);
  if (!setUp) {
    return { kind: "notSetUp", setUpBy: setUpByOf(inputs.deployment) };
  }
  if (GATES[id].switch && inputs.switchOn === false) {
    return { kind: "turnedOff" };
  }
  return { kind: "on" };
}

/** Who is reading. */
export type GateReader = {
  /** An admin of the organization: they can turn a permission switch on. */
  admin: boolean;
  /** Whoever runs this OpenBot: an admin of one a company runs, or OpenBot Desktop's one person. */
  setsUp: boolean;
  /** Which OpenBot: OpenBot Desktop's (`personal`) or a team's. */
  edition: "personal" | "team";
};

export type GateNotice = {
  text: string;
  /** Where the reader can change it, for the one reader who can. */
  action?: { label: string; to: "/settings/setup" | "/admin/permissions" };
};

/**
 * The one sentence for something this OpenBot doesn't have set up where it runs: "Slack isn't
 * available on this OpenBot yet." Never followed by "ask an admin": no admin's switch turns it on.
 */
export function notAvailableSentence(subject: string, plural = false): string {
  return `${subject} ${plural ? "aren't" : "isn't"} available on this OpenBot yet.`;
}

/** {@link notAvailableSentence} for a gate, by its own name or the one a screen gives it. */
export function notAvailableText(
  id: GateId,
  subject: string = GATES[id].subject,
): string {
  return notAvailableSentence(subject, GATES[id].plural);
}

/**
 * Where a Bot can reach the person, naming only the ways that are on for them: "Bots reach you here
 * once you link Slack or Microsoft Teams, or connect a phone." With none on, nowhere is named: on
 * OpenBot Cloud, with no Slack, it said to link Slack all the same.
 */
export function reachSentence(on: {
  slack: boolean;
  teams: boolean;
  sms: boolean;
}): string {
  const chats = [on.slack && "Slack", on.teams && "Microsoft Teams"].filter(
    (name): name is string => Boolean(name),
  );
  const ways = [
    chats.length > 0 && `link ${chats.join(" or ")}`,
    on.sms && "connect a phone",
  ].filter((way): way is string => Boolean(way));
  return ways.length === 0
    ? "Bots reach you in OpenBot for now."
    : `Bots reach you here once you ${ways.join(", or ")}.`;
}

/**
 * What to say about a gate that isn't on, or null where it is. `subject` names the feature as the
 * screen does where that reads better than the gate's own name ("A browser" on the browser page).
 */
export function gateNotice(
  id: GateId,
  state: GateState,
  reader: GateReader,
  subject: string = GATES[id].subject,
): GateNotice | null {
  const gate = GATES[id];
  if (state.kind === "notSetUp") {
    const text = notAvailableText(id, subject);
    const setupSays =
      gate.setupRow === "always" ||
      (gate.setupRow === "team" && reader.edition === "team");
    // Only whoever runs this OpenBot can set it up, and only where Setup says how.
    return state.setUpBy === "admin" && reader.setsUp && setupSays
      ? { text, action: { label: "Set it up", to: "/settings/setup" } }
      : { text };
  }
  if (state.kind === "turnedOff") {
    return reader.admin
      ? {
          text: `${subject} ${gate.plural ? "are" : "is"} turned off for you in Permissions.`,
          action: { label: "Open Permissions", to: "/admin/permissions" },
        }
      : {
          text: `An admin turned off ${subject === gate.subject ? gate.name : subject} for you. Ask an admin to turn ${gate.plural ? "them" : "it"} on.`,
        };
  }
  return null;
}
