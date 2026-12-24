import { notAvailableText } from "@openbot/shared/feature-gates";
import type { AppSetup } from "@/lib/api/generated/model";
import { vendorNameOf } from "@/lib/apps/vendor-name";

/**
 * The words an admin Plugins screen uses for the directory's ACTIVE service, and nothing of the
 * other's (spec D11).
 *
 * TWO DIFFERENT QUESTIONS, AND CONFLATING THEM IS THE TRAP. A screen that FILTERS by where an app
 * came from needs no service name: an app's `source` says `directory`, whichever service that is. A
 * screen that NAMES the service (its own directory page, the setting an admin sets) cannot derive
 * the name from an app that happens to exist, so it reads {@link directoryProvider} off getAppSetup
 * and asks this module for the words.
 *
 * Pure functions, so the vocabulary is pinned without a DOM. Nothing here carries a key or a
 * capability: the provider is a NAME.
 */
export type PluginsProvider = NonNullable<AppSetup["directoryProvider"]>;

/**
 * The service the directory comes from, as getAppSetup names it: `"composio"` before it has
 * answered, or where it names none, so a label never blanks.
 */
export function directoryProvider(
  setup: AppSetup | undefined,
): PluginsProvider {
  return setup?.directoryProvider ?? "composio";
}

/**
 * Which edition reads the sentence. The team edition's words are for an admin and for each person
 * in a team; the personal edition has one person, on their own computer, and is spoken to as "you".
 * `managePaths(...).edition` carries it, read from the deployment's capabilities.
 */
export type Edition = "team" | "personal";

/**
 * What this person actually does to connect: click through a consent screen, type a secret, or
 * nothing at all. See `kindOf` in `brokered-account-row.tsx`, which reads it off the app's scheme.
 */
export type BrokeredAccountKind = "consent" | "fields" | "no-auth";

/** The app a personal sentence names, and how it is connected. */
export type BrokeredApp = { title: string; kind: BrokeredAccountKind };

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Whether an app came from the directory, whichever service that is. Filters; never names. */
export function fromDirectory(app: { source: string }): boolean {
  return app.source === "directory";
}

/*
 * NO VENDOR NAME IN ANY OF IT. A person connects their work apps through OpenBot, and the broker
 * behind it (Composio or Arcade) is never named on a screen, the admin's included. The one vendor
 * word left is the environment variable an admin sets, because that name is the whole remedy.
 */
export type ProviderVocabulary = {
  /** The directory entry's label, as the "More apps" row and the picker title say it. */
  directoryLabel: string;
  /** The environment variable an operator sets to turn the broker on. */
  envVar: string;
  /*
   * No route path here. Where the directory screen lives depends on the edition (under Admin, or
   * under Settings), so `managePaths(...).brokerDirectory(provider)` names it, from the same
   * generated route tree: a path no route file answers still stops compiling.
   */
};

const VOCABULARY: Record<PluginsProvider, ProviderVocabulary> = {
  composio: { directoryLabel: "Browse connectors", envVar: "COMPOSIO_API_KEY" },
  arcade: { directoryLabel: "Browse connectors", envVar: "ARCADE_API_KEY" },
};

/*
 * What the "More apps" row says once the key is set, in each edition. NO APP COUNT, on either
 * provider: the directory is the vendor's, nobody here counts it, and it keeps growing. Composio's
 * sentence once said "a few hundred apps" while its directory listed over 1,600.
 */
const DIRECTORY_DESCRIPTION: Record<Edition, string> = {
  team: "Connectors nobody here has reviewed. Each person connects their own account.",
  personal: "More connectors you can connect.",
};

export function providerVocabulary(
  provider: PluginsProvider,
): ProviderVocabulary {
  return VOCABULARY[provider];
}

/**
 * What a failed directory read says when the server sent no message of its own.
 *
 * ONE SENTENCE FOR BOTH THE QUERY AND THE SCREEN, so the two layers cannot drift: the query layer's
 * fallback once spelled a vendor on its own and printed Composio's name on an Arcade deployment.
 */
export function directoryReadFailure(_provider: PluginsProvider): string {
  return "Couldn't load the connectors you can connect. Try again in a moment.";
}

/**
 * The directory screen's own two sentences: its description and its search section's.
 *
 * `reader` is the edition, or, in the team edition opened from Connections, what a press does there:
 * an admin adds the app for everyone and connects their own account (`connect`), and a member asks an
 * admin for it (`request`). Opened from Admin (`team`), adding connects nobody: each person connects
 * their own account afterwards.
 */
export function directoryDescriptions(
  reader: Edition | "connect" | "request" = "team",
): {
  page: string;
  search: string;
} {
  const search = "Search by name. Nobody here has reviewed these connectors.";
  switch (reader) {
    case "personal":
      return {
        page: "Connect an account so your Bots can use the service.",
        search: "Search by name. OpenBot hasn't reviewed these connectors.",
      };
    case "connect":
      return {
        page: "Connect your account to use the service. Everyone in your organization can then connect their own account.",
        search,
      };
    case "request":
      return {
        page: "Find a connector and ask an admin for it. Once it's ready, connect your own account.",
        search,
      };
    default:
      return {
        page: "Add a connector to make its tools available to Bots. Each person still connects their own account before a Bot reads anything.",
        search,
      };
  }
}

/**
 * The "More apps" section's own sentence. Admin's Plugins list only: the personal edition lists its
 * apps under Connections, with the directory as one more tile ({@link moreAppsRow}).
 */
export function moreAppsSectionDescription(_provider: PluginsProvider): string {
  return "More connectors people can connect through OpenBot. Nobody here has reviewed them.";
}

/**
 * The one row under "More apps".
 *
 * `linked` is whether the row goes anywhere. Both providers have a directory screen, so the row
 * links exactly when the key is configured — and the function tests the configuration and never the
 * vendor. An unconfigured row states its setting and links nowhere, because there is nowhere to go
 * until the key is set.
 */
export type MoreAppsRow = {
  title: string;
  description: string;
  linked: boolean;
};

/** Where the personal edition's one person turns connecting apps on: Settings, Setup. */
const PERSONAL_SET_UP = "Set it up in Settings under Setup.";

export function moreAppsRow(
  provider: PluginsProvider,
  configured: boolean,
  edition: Edition = "team",
  hosted = false,
): MoreAppsRow {
  const { directoryLabel, envVar } = VOCABULARY[provider];
  if (!configured) {
    return {
      title: directoryLabel,
      description:
        edition === "personal"
          ? `Not set up yet. ${PERSONAL_SET_UP}`
          : hosted
            ? // OpenBot Cloud (`managePaths().hosted`): its admins hold no environment, and nothing they do turns it on.
              notAvailableText("appDirectory")
            : `Not set up. Set ${envVar} on this deployment to browse its connectors.`,
      linked: false,
    };
  }
  return {
    title: directoryLabel,
    description: DIRECTORY_DESCRIPTION[edition],
    linked: true,
  };
}

/**
 * The Connection card's sentence for a brokered app.
 *
 * `personal` is the app, given only by the personal edition's page: there is one person there, so
 * the sentence names their own account in the app, and an app with no account says so.
 */
export function brokeredConnectionDescription(
  _provider: PluginsProvider,
  personal?: BrokeredApp,
): string {
  if (!personal)
    return "Each person connects their own account through OpenBot.";
  if (personal.kind === "no-auth")
    return `${capitalised(personal.title)} works through OpenBot without an account.`;
  return `Connect your ${vendorNameOf(personal.title)} account through OpenBot.`;
}

/**
 * The "How this is reached" row for a brokered app: its sentence and its badge.
 *
 * `personal` as above. What it says is what happens at sign-in: a consent app sends you to the
 * app's own sign-in page in your browser (`useBrokeredAccount` leaves for the broker's
 * authorization URL), so OpenBot never holds the password; a key app takes a key you paste, so
 * that sentence promises nothing about passwords; and an app with no account has nothing to sign
 * in to.
 *
 * `takesKey` is the team edition's key app, read by the same page. "There is no token to paste"
 * was said on those too, right above a Connect that asks for one.
 */
export function brokeredReach(
  _provider: PluginsProvider,
  personal?: BrokeredApp,
  takesKey = false,
  hosted = false,
): {
  description: string;
  badge: string;
} {
  const badge = "Through OpenBot";
  if (!personal) {
    return {
      description: takesKey
        ? "Each person connects their own account with a key from the connector, and a Bot sees only what that person can see."
        : `${hosted ? "OpenBot" : "This deployment"} holds one key for every connector like this. Each person connects their own account, and a Bot sees only what that person can see. There is no token to paste.`,
      badge,
    };
  }
  const { title, kind } = personal;
  return {
    description:
      kind === "consent"
        ? `You sign in to ${title} in your browser. OpenBot never sees your password.`
        : kind === "fields"
          ? `You connect with a key from your ${vendorNameOf(title)} account. Your Bots use it as you.`
          : "There's nothing to sign in to.",
    badge,
  };
}

/** What disconnecting a brokered account does, said where the button is. */
export function brokeredDisconnectNote(_provider: PluginsProvider): string {
  return "Disconnecting also removes OpenBot's access to your account.";
}

/**
 * What is said where the deployment has no key for the active broker.
 *
 * `reader` is who can act on it, in the team edition. An admin's page of an OpenBot they run names
 * the variable they set. Anywhere else it is said by the one rule for a missing feature
 * (shared/feature-gates.ts), as the server says it (`BrokerUnconfiguredError`'s person sentence):
 * not available on this OpenBot, and nobody is sent to an admin, who has no switch that turns it on.
 * On OpenBot Cloud nobody in the organization can set it up at all.
 *
 * The personal edition has no grants to keep, whichever page it is: the one person sets it up
 * themselves, on Settings' Setup page, whose "More apps" row names what to set.
 */
export function brokeredKeyMissing(
  provider: PluginsProvider,
  edition: Edition = "team",
  reader: "admin" | "person" = "admin",
  hosted = false,
): string {
  const notHere = notAvailableText("appDirectory");
  if (edition === "personal")
    return `${notHere} You can't connect or disconnect this account here until it is. ${PERSONAL_SET_UP}`;
  if (reader === "person")
    return `${notHere} This account can't be connected or disconnected here.`;
  if (hosted)
    return `${notHere} This account can't be connected or disconnected here. The connector stays turned on, and its tool grants still stand.`;
  return `Set ${VOCABULARY[provider].envVar} on this deployment. Until then, this account can't be connected or disconnected here. The connector stays turned on, and its tool grants still stand.`;
}

/**
 * What a Disconnect would also end, said beside the Disconnect, from the server's computed answer.
 *
 * NULL WHEN THERE IS NOTHING TO SAY. An app with no siblings gets no warning block at all, not an
 * empty one: a warning about apps that will not be touched teaches people to dismiss the one that
 * matters. `unanswered` is a COUNT and never names, because an app that could not be asked about
 * has no name this deployment could vouch for.
 *
 * It names the apps and promises nothing about confinement (D30): which other apps a consent covers
 * is the provider's property, and this sentence reports what the server counted rather than what it
 * hopes.
 */
export function disconnectSiblingsNotice(answer: {
  siblings: readonly string[];
  unanswered: number;
}): string | null {
  const { siblings, unanswered } = answer;
  const parts: string[] = [];
  if (siblings.length > 0) {
    parts.push(
      `Disconnecting also ends your access to ${joinNames(siblings)}, which ${siblings.length === 1 ? "shares" : "share"} this connection.`,
    );
  }
  if (unanswered > 0) {
    parts.push(
      siblings.length > 0
        ? `${unanswered} other ${unanswered === 1 ? "connector" : "connectors"} couldn't be checked and may be affected too.`
        : `${unanswered} ${unanswered === 1 ? "connector" : "connectors"} on this connection couldn't be checked, so disconnecting may end ${unanswered === 1 ? "it" : "them"} too.`,
    );
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Whether a directory route may answer on this deployment.
 *
 * `pending` until getAppSetup has said which service this is: the default of `"composio"` is right
 * for a label and wrong for a gate, because acting on it would fire a request for the other
 * service's directory page in the moment before the answer arrives.
 */
export function directoryRouteDecision(
  routeProvider: PluginsProvider,
  setup: AppSetup | undefined,
): "pending" | "render" | "redirect" {
  if (!setup) return "pending";
  return directoryProvider(setup) === routeProvider ? "render" : "redirect";
}
