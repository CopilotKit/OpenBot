/**
 * An app a Bot couldn't use, drawn in the conversation as the web app's app-access card, with the same sentence and
 * the same press (app/src/components/channels/app-access-card.tsx, and the words and buttons of
 * app/src/components/plugins/app-access-action.tsx). A step that only said "Used a tool" while the Bot's reply pointed
 * at a card the phone never drew left the person nothing to press (reported in dogfooding).
 *
 * WHAT DRAWS ONE. A step's answer that names the app (shared/connect-prompt.ts, copied in ./shared-copy/tool-name.js):
 * a refusal carrying the marker, or the answer of `show_app_access`, the one tool whose whole job is to put this card
 * on screen. A step read back over REST has no name (./run-steps.ts), so its answer alone decides; a step whose name
 * the socket carried is drawn only when it is that tool or a refusal. The card asks the server for the app's state
 * either way, so it only ever shows what is true and offers the person's own next step.
 *
 * THE WEB APP'S OWN WORDS. Each function below is the web app's of the same name, kept line for line, so the phone
 * says exactly what the web app says; tests/app-access-words.test.ts holds the phone's to the web app's for every
 * state. Where the phone can't take a step the web app links to (an admin's set-up page), it says where to.
 *
 * Nothing here draws: it is the part the tests read. ./components/app-access-card.tsx draws it.
 */
import type { BotApp } from "./api/generated/model";
import { notAvailableText } from "./shared-copy/feature-gates";
import {
  type AnotherAccountPrompt,
  type ConnectPrompt,
  readAnotherAccountPrompt,
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
  withoutOpenBotNotes,
} from "./shared-copy/tool-name";

export type { AnotherAccountPrompt, ConnectPrompt };

/** What a refused call's answer starts with (`REFUSAL_MARKER`, app/src/lib/plugins/tool-result.ts). */
const REFUSED = "Refused.";

/**
 * A step's answer as the tool gave it. A tool returns a string and the run carries it as JSON, so it can arrive
 * encoded: quotes around it, and every quote inside escaped (`asText` in tool-result.ts). Read without the notes OpenBot
 * wrote onto it for the model (`withoutOpenBotNotes`, shared/openbot-notes.ts).
 */
export function toolAnswer(text: string): string {
  const trimmed = withoutOpenBotNotes(text).trim();
  if (!trimmed.startsWith('"')) return trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed.trim() : trimmed;
  } catch {
    return trimmed;
  }
}

/** A Team Bot asking the person whose turn it was to use their own account at an app. */
export type TeamBotConsent = {
  botId: string;
  serverId: string;
  message: string;
};

/** A card a step's answer asks for: an app to get ready, one more account at an app, or a Team Bot's ask. */
export type AppPrompt =
  | { kind: "access"; prompt: ConnectPrompt }
  | { kind: "another"; prompt: AnotherAccountPrompt }
  | { kind: "consent"; consent: TeamBotConsent };

/** What a Team Bot's ask starts with, after the refusal's marker (`TEAM_BOT_CONSENT_MARKER`, app/src/lib/team-bots.ts). */
const TEAM_BOT_CONSENT_MARKER = "[team-bot-consent]";

/** The web app's `readTeamBotConsent`: a Team Bot's ask, or null for any other text. */
export function readTeamBotConsent(
  text: string | undefined,
): TeamBotConsent | null {
  if (!text?.startsWith(TEAM_BOT_CONSENT_MARKER)) return null;
  const rest = text.slice(TEAM_BOT_CONSENT_MARKER.length);
  const end = rest.indexOf("}");
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(rest.slice(0, end + 1)) as {
      botId?: unknown;
      serverId?: unknown;
    };
    if (typeof parsed.botId !== "string" || typeof parsed.serverId !== "string")
      return null;
    return {
      botId: parsed.botId,
      serverId: parsed.serverId,
      message: rest.slice(end + 1).trim(),
    };
  } catch {
    return null;
  }
}

/**
 * The card a step's answer asks for, or null. `name` is the call's, where the socket carried it: only a refusal, or
 * `show_app_access`'s own answer, is read for a card. Undefined, a step read back with no name, is read by its answer.
 */
export function appPromptOf(
  text: string | undefined | null,
  name?: string,
): AppPrompt | null {
  if (!text) return null;
  const answer = toolAnswer(text);
  if (answer.startsWith(REFUSED)) {
    const body = answer.slice(REFUSED.length).trim();
    // A Team Bot asking to use this person's own account draws its consent card, as on the web app.
    const consent = readTeamBotConsent(body);
    if (consent) return { kind: "consent", consent };
    const prompt = readConnectPrompt(body);
    return prompt ? { kind: "access", prompt } : null;
  }
  if (name !== undefined && name !== SHOW_APP_ACCESS_TOOL) return null;
  const prompt = readConnectPrompt(answer);
  if (prompt) return { kind: "access", prompt };
  const another = readAnotherAccountPrompt(answer);
  return another ? { kind: "another", prompt: another } : null;
}

/** The actions a `tools` prompt asks the app to be read for; none for any other reason. */
export function promptActions(prompt: ConnectPrompt): string[] | undefined {
  return prompt.reason === "tools" && prompt.actions?.length
    ? prompt.actions
    : undefined;
}

/** One app on one Bot for the person looking, in the web app's shape (`AppAccess`, app/src/lib/app-access/queries.ts). */
export type AppAccess = {
  key: string;
  displayName: string;
  logo: string | null;
  source: BotApp["source"];
  account: BotApp["account"];
  connect: BotApp["connect"];
  state: BotApp["state"];
  unavailable: BotApp["unavailable"];
  /** The web app's `cannotConnect`: why nobody can connect it here, or null. */
  cannotConnect: string | null;
  accountHolder: BotApp["accountHolder"];
  asksFirst: boolean;
  granted: boolean;
  ownerGrants: BotApp["ownerGrants"];
  givenByOwner: boolean;
  /** The web app's `teammatesUse`: whose account people it's shared with use. Undefined from an older OpenBot. */
  teammatesUse?: string | null;
  needsConnect: boolean;
  connectedAt: string | null;
  requestKind: BotApp["requestKind"];
  request: BotApp["pendingRequest"];
  /** Undefined from an OpenBot from before the server said: the sentence then decides from the state and the Bot. */
  restrictedBy?: string | null;
};

/** The web app's `appAccessOf`. */
export function appAccessOf(app: BotApp): AppAccess {
  return {
    key: app.id,
    displayName: app.title,
    logo: app.logo,
    source: app.source,
    account: app.account,
    connect: app.connect,
    state: app.state,
    unavailable: app.unavailable,
    cannotConnect: app.cannotConnect ?? null,
    accountHolder: app.accountHolder,
    asksFirst: app.asksFirst,
    granted: app.granted,
    ownerGrants: app.ownerGrants,
    givenByOwner: app.givenByOwner,
    ...(app.teammatesUse !== undefined
      ? { teammatesUse: app.teammatesUse }
      : {}),
    needsConnect: app.needsConnect,
    connectedAt: app.connectedAt,
    requestKind: app.requestKind,
    request: app.pendingRequest,
    ...(app.restrictedBy !== undefined
      ? { restrictedBy: app.restrictedBy }
      : {}),
  };
}

/** An admin, to name: the web app's `AdminName` (app/src/lib/organizations/admin-names.ts). */
export type AdminName = { name: string | null; email: string };

const NAMED = 3;

function named(admin: AdminName, withEmail: boolean): string {
  const name = admin.name?.trim() ?? "";
  const email = admin.email.trim();
  if (!name) return email;
  return withEmail && email ? `${name} (${email})` : name;
}

function list(people: string[], last: "and" | "or"): string {
  const shown = people.slice(0, NAMED);
  const more = people.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  if (shown.length < 2) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} ${last} ${shown.at(-1)}`;
}

function nameable(admins: readonly AdminName[]): string[] {
  return admins
    .map((admin) => named(admin, true))
    .filter((text) => text.length > 0);
}

/** "Only an admin can give it: Priya Raman (priya@northwind.test) or Ines Duarte (ines@northwind.test)." */
export function withAdmins(
  sentence: string,
  admins: readonly AdminName[],
): string {
  const people = nameable(admins);
  if (people.length === 0) return sentence;
  return `${sentence.replace(/[.\s]+$/, "")}: ${list(people, "or")}.`;
}

/** Where a request went: "Sent to Priya Raman and Morgan Reyes." Empty with nobody to name. */
export function sentTo(admins: readonly AdminName[]): string {
  const people = admins
    .map((admin) => named(admin, false))
    .filter((text) => text.length > 0);
  if (people.length === 0) return "";
  return `Sent to ${list(people, "and")}.`;
}

/** Apps open (getAppsSetting), and whether the person owns this Bot; null where apps are locked down. */
export type OpenApps = { owner: boolean } | null;

export type Edition = "team" | "personal";

/** The web app's `SHARED_BOT_APPS` (app/src/lib/app-access/restriction.ts). */
export const SHARED_BOT_APPS =
  "This is a shared Bot. Connectors given to it reach everyone who uses it, so an admin gives them.";
/** The web app's `YOUR_OWN_BOT_INSTEAD`. */
export const YOUR_OWN_BOT_INSTEAD = "Add it to your own Bot instead.";

/** The web app's `openToMember`. */
function openToMember(access: AppAccess, ownerless = false): boolean {
  if (access.state === "disabled")
    return access.unavailable === null || access.unavailable === "absent";
  return (
    access.state === "not_granted" && access.ownerGrants === "any" && !ownerless
  );
}

/** The web app's `namesAnAdmin`: whether the sentence names the admins, so they are read. */
export function namesAnAdmin(
  access: AppAccess,
  edition: Edition,
  admin: boolean,
  open: OpenApps = null,
  ownerless = false,
): boolean {
  if (admin || edition !== "team") return false;
  if (access.cannotConnect) return false;
  if (access.restrictedBy !== undefined)
    return (
      access.restrictedBy !== null && access.restrictedBy !== "bot_not_yours"
    );
  if (open && !ownerless && openToMember(access)) return false;
  return (
    access.state === "not_granted" ||
    access.state === "disabled" ||
    access.state === "shared_not_connected" ||
    access.state === "shared_not_approved"
  );
}

/**
 * The web app's `ownAccountsWords` (app/src/components/bot-profile/own-accounts-notice.tsx): the apps a Bot uses on
 * each person's own account, said on the Sharing screen. Null where it holds none, or the server doesn't say.
 */
export function ownAccountsWords(
  apps: readonly Pick<AppAccess, "displayName" | "teammatesUse">[],
): string | null {
  const own = apps.filter((app) => app.teammatesUse === "own");
  if (own.length === 0) return null;
  const titles = own.map((app) => app.displayName);
  const listed =
    titles.length < 2
      ? titles.join("")
      : `${titles.slice(0, -1).join(", ")} and ${titles.at(-1)}`;
  const accounts = own.length === 1 ? "account" : "accounts";
  return `People who use this Bot use their own ${listed} ${accounts}. It asks each of them first.`;
}

/** The web app's `appAccessSentence`. */
export function appAccessSentence(
  access: AppAccess,
  bot?: string,
  edition: Edition = "team",
  admin = false,
  admins: readonly AdminName[] = [],
  open: OpenApps = null,
  ownerless = false,
): string {
  const name = access.displayName;
  const owners = access.accountHolder === "owner";
  // Nobody can connect it here: the server's sentence, and no press (`cardPress`).
  if (access.cannotConnect) return access.cannotConnect;
  if (
    edition === "personal" &&
    (access.state === "not_granted" ||
      (access.state === "disabled" &&
        (access.unavailable === null || access.unavailable === "absent")))
  )
    return `${name} isn't connected yet.`;
  if (admin && edition === "team") {
    const missing = adminSentence(access);
    if (missing) return missing;
  }
  if (edition === "team" && !admin && access.restrictedBy !== undefined) {
    const said = restrictedSentence(access, bot, admins);
    if (said) return said;
  }
  if (
    access.restrictedBy === undefined &&
    open &&
    edition === "team" &&
    !admin &&
    openToMember(access, ownerless)
  ) {
    if (ownerless) return notYoursToGive(access, bot, admins);
    if (!open.owner) return notYoursToGive(access, bot);
    return access.state === "not_granted"
      ? `This Bot hasn't been given ${name} yet.`
      : `${name} isn't connected yet.`;
  }
  switch (access.state) {
    case "ready":
      if (owners)
        return `Ready to use. This Bot uses its owner's ${name} account.`;
      if (access.asksFirst)
        return `Ready to use with your own ${name} account. You'll be asked to allow it the first time.`;
      return "Ready to use.";
    case "not_connected":
      return `You haven't connected your ${name} account yet.`;
    case "reconnect":
      return owners
        ? `This Bot uses its owner's ${name} account, which needs reconnecting. Only the Bot's owner can reconnect it.`
        : `Your ${name} account needs reconnecting.`;
    case "shared_not_connected":
      return withAdmins(
        `Your organization's ${name} account isn't connected yet. Only an admin can connect it.`,
        admins,
      );
    case "shared_not_approved":
      return withAdmins(
        `This Bot reaches more people than an admin approved for your organization's ${name} account. Only an admin can approve it.`,
        admins,
      );
    case "disabled":
      return disabledSentence(access, edition, admins);
    case "not_granted":
      if (access.restrictedBy) return onlyAnAdmin(access, admins);
      return access.ownerGrants === "any" && !ownerless
        ? withAdmins(
            `This Bot hasn't been given ${name}. Its owner can give it, or an admin.`,
            admins,
          )
        : withAdmins(
            `This Bot hasn't been given ${name}. Only an admin can give it.`,
            admins,
          );
    case "owner_grantable": {
      const yours = access.account === "personal" ? `your ${name}` : name;
      const ask = `Let ${bot ?? "this Bot"} use ${yours}?`;
      return access.needsConnect ? `${ask} Connect it first.` : ask;
    }
    default:
      // A state this app doesn't know (the tolerant reader, mobile/AGENTS.md).
      return `${name} isn't ready for this Bot yet.`;
  }
}

/** The web app's `notYoursToGive`. */
export function notYoursToGive(
  access: AppAccess,
  bot?: string,
  admins?: readonly AdminName[],
): string {
  const owner = bot ? `${bot}'s` : "this Bot's";
  const who = admins
    ? withAdmins(
        `Only an admin can give ${access.displayName} to ${bot ?? "this Bot"}.`,
        admins,
      )
    : `Only ${owner} owner or an admin can give it ${access.displayName}.`;
  const ask = access.request ? "" : " Request access to ask for it.";
  return `${who}${ask}${connectsOwnToo(access) ? " You can connect your own account now too." : ""}`;
}

/** The web app's `restrictedSentence`. */
function restrictedSentence(
  access: AppAccess,
  bot: string | undefined,
  admins: readonly AdminName[],
): string | null {
  const name = access.displayName;
  switch (access.restrictedBy) {
    case undefined:
      return null;
    case null:
      if (access.state === "not_granted")
        return `This Bot hasn't been given ${name} yet.`;
      if (access.state === "disabled") return `${name} isn't connected yet.`;
      return null;
    case "bot_ownerless": {
      const ownBot =
        access.ownerGrants === "any" ||
        (access.state === "disabled" &&
          (access.unavailable === null || access.unavailable === "absent"));
      const shared = withAdmins(SHARED_BOT_APPS, admins);
      return ownBot ? `${shared} ${YOUR_OWN_BOT_INSTEAD}` : shared;
    }
    case "bot_not_yours":
      return notYoursToGive(access, bot);
    case "owner_apps_off":
      return withAdmins(
        `This Bot hasn't been given ${name}. An admin turned off giving your own Bots access to connectors, so only an admin can give it.`,
        admins,
      );
    case "app_not_approved":
      return withAdmins(
        `Your organization uses only connectors an admin approved, and ${name} isn't one yet. Only an admin can add it.`,
        admins,
      );
    case "app_admins_only":
    case "apps_locked_down":
      return onlyAnAdmin(access, admins);
    default:
      return null;
  }
}

/** The web app's `onlyAnAdmin`. */
function onlyAnAdmin(access: AppAccess, admins: readonly AdminName[]): string {
  const name = access.displayName;
  return access.state === "disabled"
    ? withAdmins(
        `${name} isn't turned on yet. Only an admin can turn it on.`,
        admins,
      )
    : withAdmins(
        `This Bot hasn't been given ${name}. Only an admin can give it.`,
        admins,
      );
}

/** The web app's `connectsOwnToo`. */
export function connectsOwnToo(access: AppAccess): boolean {
  if (access.account !== "personal" || access.accountHolder === "owner")
    return false;
  if (access.state === "disabled")
    return (
      access.source !== "address" &&
      (access.unavailable === null || access.unavailable === "absent")
    );
  return access.state === "not_granted" && access.connectedAt === null;
}

/** The web app's `adminSentence`. */
function adminSentence(access: AppAccess): string | null {
  const name = access.displayName;
  switch (access.state) {
    case "not_granted":
      return `This Bot hasn't been given ${name} yet.`;
    case "shared_not_connected":
      return `Your organization's ${name} account isn't connected yet.`;
    case "disabled":
      switch (access.unavailable) {
        case "directory_unavailable":
          return `${name} isn't set up yet.`;
        case "scheme_unreadable":
        case "oauth_client_missing":
        case "token_missing":
          return `${name} isn't fully set up yet.`;
        default:
          return `${name} isn't connected yet.`;
      }
    default:
      return null;
  }
}

/** The web app's `disabledSentence`. */
function disabledSentence(
  access: AppAccess,
  edition: Edition,
  admins: readonly AdminName[],
): string {
  const name = access.displayName;
  if (edition === "personal")
    return access.unavailable === "directory_unavailable"
      ? `${name} isn't set up yet. Set it up to connect it.`
      : `${name} isn't fully set up yet. Set it up to finish.`;
  switch (access.unavailable) {
    case "directory_unavailable":
      // Not set up where OpenBot runs, which no admin's switch turns on (shared/feature-gates.ts).
      return notAvailableText("appDirectory", `Connecting ${name}`);
    case "scheme_unreadable":
    case "oauth_client_missing":
    case "token_missing":
      return withAdmins(
        `${name} isn't fully set up yet. Only an admin can finish setting it up.`,
        admins,
      );
    default:
      return withAdmins(
        `${name} isn't turned on yet. Only an admin can turn it on.`,
        admins,
      );
  }
}

/**
 * The card's `asRefused`: the live state, or the refusal's where only the refusal can know, an account the vendor lost
 * that the server still reads as `ready`. A connection made after the refusal is the reconnection.
 */
export function asRefused(live: AppAccess, prompt: ConnectPrompt): AppAccess {
  if (live.state !== "ready") return live;
  if (
    prompt.at &&
    live.connectedAt &&
    Date.parse(live.connectedAt) > Date.parse(prompt.at)
  )
    return live;
  if (prompt.reason === "reconnect") return { ...live, state: "reconnect" };
  if (prompt.reason === "shared")
    return {
      ...live,
      state: "shared_not_connected",
      requestKind: null,
      request: null,
    };
  return live;
}

/** Who is looking, at which Bot, and what the organization says of it: what the card's words depend on. */
export type CardSetting = {
  bot?: string;
  edition: Edition;
  admin: boolean;
  admins: readonly AdminName[];
  open: OpenApps;
  ownerless: boolean;
};

/** The card's `refusedSentence`. */
export function refusedSentence(
  access: AppAccess,
  prompt: ConnectPrompt,
  { bot, edition, admin, admins, open, ownerless }: CardSetting,
): string {
  if (
    prompt.reason === "tools" &&
    (access.state === "not_granted" || access.state === "owner_grantable")
  ) {
    if (
      access.restrictedBy !== undefined &&
      access.state === "not_granted" &&
      edition === "team" &&
      !admin
    )
      return toolsSentence(
        access.displayName,
        prompt.need,
        bot,
        access.restrictedBy === null,
        admins,
        access.restrictedBy === "bot_not_yours",
        access.request !== null,
        access.restrictedBy === "bot_ownerless",
      );
    const ownersGive =
      open !== null &&
      edition === "team" &&
      access.ownerGrants === "any" &&
      !ownerless;
    const gives =
      access.state === "owner_grantable" ||
      admin ||
      edition === "personal" ||
      (ownersGive && open.owner);
    return toolsSentence(
      access.displayName,
      prompt.need,
      bot,
      gives,
      admins,
      ownersGive,
      access.request !== null,
    );
  }
  if (
    access.state === "shared_not_connected" &&
    prompt.reason === "shared" &&
    !access.requestKind
  )
    return admin
      ? `Your organization's ${access.displayName} account needs reconnecting.`
      : withAdmins(
          `Your organization's ${access.displayName} account needs reconnecting. Only an admin can reconnect it.`,
          admins,
        );
  return appAccessSentence(
    access,
    bot,
    edition,
    admin,
    admins,
    open,
    ownerless,
  );
}

/** The card's `toolsSentence`. */
function toolsSentence(
  app: string,
  need: string | undefined,
  bot: string | undefined,
  gives: boolean,
  admins: readonly AdminName[],
  ownersGive = false,
  requested = false,
  shared = false,
): string {
  const who = bot ?? "This Bot";
  const doing = plainNeed(need);
  const first = doing
    ? `${who} can't ${doing} yet.`
    : `${who} needs more of ${app} for this.`;
  if (gives) return first;
  if (shared) return `${first} ${withAdmins(SHARED_BOT_APPS, admins)}`;
  if (ownersGive)
    return `${first} Only its owner or an admin can give it that.${requested ? "" : " Request access to ask for it."}`;
  return withAdmins(`${first} Only an admin can give it that.`, admins);
}

/** The card's `plainNeed`. */
function plainNeed(need: string | undefined): string {
  const words = (need ?? "")
    .trim()
    .replace(/^to\s+/i, "")
    .replace(/[\s.!;:,]+$/, "")
    .trim();
  return /^[A-Z][^A-Z]/.test(words)
    ? words.charAt(0).toLowerCase() + words.slice(1)
    : words;
}

/** Whether the Bot stopped for this app: always so of a refusal, and as `show_app_access` found it otherwise. */
export function blockedWhenAsked(prompt: ConnectPrompt): boolean {
  return prompt.reason !== "access" || prompt.blocked === true;
}

/**
 * The card's sentence, as the web app's `LiveAppAccessCard` picks it. `carrying` is whether the conversation carries
 * on, or offers to, from this card (`carried || inHand || offer` there).
 */
export function cardSentence(
  access: AppAccess,
  prompt: ConnectPrompt,
  setting: CardSetting,
  { sawBlocked, carrying }: { sawBlocked: boolean; carrying: boolean },
): string {
  const name = access.displayName;
  const becameReady = blockedWhenAsked(prompt) || sawBlocked;
  if (access.state !== "ready") return refusedSentence(access, prompt, setting);
  if (becameReady && carrying) return `${name} is ready now.`;
  if (prompt.reason !== "access")
    return `${name} is ready now. Ask again and the Bot can use it.`;
  return refusedSentence(access, prompt, setting);
}

/** The press the card offers, as the web app's `appAccessButton` picks it, and what it is called. */
export type CardPress =
  /** The personal edition: turned on, then connected (`PersonalConnectAction`). */
  | { kind: "personal"; label: "Connect" }
  /** The person's own account (`ConnectAction`): its sign-in, or its key form on the app's own screen. */
  | { kind: "connect"; label: "Connect" | "Reconnect"; keyForm: boolean }
  /** A Bot the person owns, given their app (`OwnerGiveAction`), connecting it first where it must. */
  | { kind: "allow"; label: "Allow" | "Connect and allow" | "Connect" }
  /** An admin's step, taken by the admin (`AdminAction`): turned on and given, then their own account. */
  | { kind: "give"; label: string }
  /** An admin's set-up, on the web app's page for it. The phone says where, and offers nothing. */
  | { kind: "elsewhere"; label: string }
  /** Asked of an admin (`RequestAction`), with adding the app and connecting their own beside it. */
  | { kind: "request"; addsOwn: boolean };

/** The web app's `signsInFirst`: the app's tools come with the sign-in, so it is signed in to first. */
export function signsInFirst(access: AppAccess): boolean {
  return (
    access.account === "personal" &&
    access.accountHolder !== "owner" &&
    (access.connect === "oauth" || access.connect === "consent") &&
    access.connectedAt === null
  );
}

/** The web app's `appAccessButton`, as which press it is. */
export function cardPress(
  access: AppAccess,
  {
    actions,
    admin,
    personal,
    open,
    ownerless,
    bot,
  }: {
    actions: string[] | undefined;
    admin: boolean;
    personal: boolean;
    open: OpenApps;
    ownerless: boolean;
    bot: string;
  },
): CardPress | null {
  if (access.state === "ready" || access.state === "shared_not_approved")
    return null;
  if (access.cannotConnect) return null;
  if (
    personal &&
    !(actions && access.state === "not_granted") &&
    (access.state === "not_granted" ||
      (access.state === "disabled" &&
        (access.unavailable === null || access.unavailable === "absent")))
  )
    return { kind: "personal", label: "Connect" };
  if (access.state === "reconnect" && access.accountHolder === "owner")
    return null;
  if (access.state === "not_connected" || access.state === "reconnect")
    return {
      kind: "connect",
      label: access.state === "reconnect" ? "Reconnect" : "Connect",
      keyForm:
        access.connect === "key" ||
        (access.state === "reconnect" && access.connect === null),
    };
  if (access.state === "owner_grantable")
    return {
      kind: "allow",
      label:
        access.needsConnect &&
        (access.connect === "key" || access.connect === null)
          ? "Connect"
          : access.needsConnect
            ? "Connect and allow"
            : "Allow",
    };
  const give = (): CardPress | null => {
    const oneClick =
      access.state === "not_granted" ||
      (access.state === "disabled" &&
        (access.unavailable === null || access.unavailable === "absent"));
    if (oneClick)
      return {
        kind: "give",
        label:
          access.state === "disabled"
            ? `Connect and give it to ${bot}`
            : `Give it to ${bot}`,
      };
    return {
      kind: "elsewhere",
      label:
        access.state !== "shared_not_connected"
          ? "Set it up"
          : access.requestKind
            ? "Connect the shared account"
            : "Reconnect the shared account",
    };
  };
  if (admin) return give();
  if (access.restrictedBy !== undefined) {
    if (
      access.restrictedBy === null &&
      (access.state === "not_granted" || access.state === "disabled")
    )
      return give();
    if (!access.request && !access.requestKind) return null;
    const addsOwn =
      (access.restrictedBy === "bot_not_yours" ||
        (access.restrictedBy === "bot_ownerless" &&
          access.state === "disabled")) &&
      connectsOwnToo(access);
    return { kind: "request", addsOwn };
  }
  if (open && openToMember(access, ownerless)) {
    if (open.owner) return give();
    if (!access.request && !access.requestKind) return null;
    return { kind: "request", addsOwn: connectsOwnToo(access) };
  }
  if (!access.request && !access.requestKind) return null;
  return { kind: "request", addsOwn: false };
}

/**
 * What a press's button says on the phone: only the verb. The sentence beside it says what is missing, and a screen
 * reader hears the web app's whole label, so "Connect and give it to Chief of Staff" is "Connect" here.
 */
export function shortLabel(press: CardPress): string {
  switch (press.kind) {
    case "connect":
      return press.label;
    case "allow":
      return press.label === "Allow" ? "Allow" : "Connect";
    case "give":
      return press.label.startsWith("Connect") ? "Connect" : "Allow";
    case "personal":
      return "Connect";
    case "request":
      return "Request";
    case "elsewhere":
      return press.label;
  }
}

/** Where the phone sends an admin for a set-up only the web app's page for it takes. */
export const SET_UP_ON_COMPUTER = "Set it up in OpenBot on your computer.";

/** What is sent as the person when the task carries on: the web app's `carryOnMessage`. */
export function carryOnMessage(...apps: string[]): string {
  const names =
    apps.length <= 1
      ? (apps[0] ?? "")
      : `${apps.slice(0, -1).join(", ")} and ${apps.at(-1)}`;
  return `${names} ${apps.length > 1 ? "are" : "is"} ready now. Please carry on.`;
}

/** How urgent a request is, as the web app's request says it. */
export const URGENCY_LABEL = {
  not_urgent: "Not urgent",
  urgent: "Urgent",
} as const;
export type Urgency = keyof typeof URGENCY_LABEL;

/** The longest note a request carries (`NOTE_LENGTH`, the API's 500). */
export const NOTE_LENGTH = 500;

/** A Team Bot consent answer, and what the card says once it is given: the web app's `TeamBotConsentCard`. */
export const CONSENT_CHOICES = [
  { decision: "allow_once", label: "Allow once" },
  { decision: "allow_always", label: "Always allow for this Bot" },
  {
    decision: "allow_all_team_bots",
    label: "Always allow for all shared Bots",
  },
  { decision: "skip", label: "Skip" },
] as const;
export type ConsentDecision = (typeof CONSENT_CHOICES)[number]["decision"];
export function consentAnswered(chosen: ConsentDecision): string {
  return chosen === "skip"
    ? "Skipped. Nothing of yours was used."
    : chosen === "allow_once"
      ? "Allowed once. Ask the Bot to try again."
      : chosen === "allow_all_team_bots"
        ? "Always allowed for every shared Bot. Ask it to try again."
        : "Always allowed for this Bot. Ask it to try again.";
}

/** One more account at an app, as the web app's `AnotherAccountCard` says it. */
export function anotherAccountSentence(
  name: string,
  newest: { label: string; identity: unknown; isDefault: boolean } | undefined,
  usedByDefault: { label: string } | undefined,
  canAddAnother: boolean,
): string {
  const first =
    newest && newest.identity === null
      ? newest.label.charAt(0).toUpperCase() + newest.label.slice(1)
      : newest?.label;
  if (newest)
    return newest.isDefault || !usedByDefault
      ? `${first} is connected. Bots use it by default.`
      : `${first} is connected. Bots use ${usedByDefault.label} unless you ask for ${newest.label}.`;
  if (!canAddAnother) return `You can't connect a second ${name} account.`;
  return usedByDefault
    ? `Connect another ${name} account. Bots keep using ${usedByDefault.label} until you make another the default.`
    : `Connect another ${name} account.`;
}
