import { SEARCH_GROUPS, searchResults } from "@openbot/shared/search-covers";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  type ComponentType,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { useBotPicks } from "@/components/agents/bot-typeahead";
import {
  ChatIcon,
  IconAnalytics,
  IconBell,
  IconBug,
  IconChartPie,
  IconCreditCard,
  IconDeviceDesktop,
  IconDevices,
  IconDownload,
  IconFile,
  IconFiles,
  IconHelpCircle,
  IconHome,
  IconInbox,
  IconKeyboard,
  IconLayoutSidebar,
  IconLifebuoy,
  IconMail,
  IconPlug,
  IconPlus,
  IconSearch,
  IconSettings,
  IconShieldTick,
  IconSparkles,
  IconStack2,
  IconWorkspace,
  ListIcon,
} from "@/components/icons";
import {
  useMedia,
  useScopeFromUrl,
} from "@/components/redesign-shell/shell-state";
import { useSectionFacts } from "@/components/settings-frame/access";
import {
  SETTINGS_SECTIONS,
  type SettingsSection,
  sectionShown,
} from "@/components/settings-frame/places";
import {
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";
import { SCROLL_ROOT } from "@/hooks/use-scroll-parent";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { AI_PROVIDERS_TITLE } from "@/lib/ai-connection/paths";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { openBotMaker } from "@/lib/bot-maker";
import { reportedFrom } from "@/lib/bug-reports/from";
import { conversationAt } from "@/lib/channels/conversation-at";
import { opensAsGroup } from "@/lib/channels/kind";
import { conversationBotNames } from "@/lib/channels/label";
import { isChannelSearchable } from "@/lib/channels/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import {
  deploymentCapabilitiesQueryOptions,
  useMainChats,
  useNoBotComputers,
  useOffersBugReports,
  useOffersConversationFiles,
  usePersonalOrder,
} from "@/lib/deployment/queries";
import { KEYBOARD_SHORTCUTS_SECTION } from "@/lib/hotkeys/hotkeys";
import { useInboxCount } from "@/lib/inbox/queries";
import { loadFailure, loadFailureText } from "@/lib/load-failure";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import {
  isNavigationLink,
  type NavigationLink,
  useNavigationItems,
} from "@/lib/navigation";
import { organizationNeedsCard, planQueryOptions } from "@/lib/plan/queries";
import { cardAction } from "@/lib/plan/words";
import {
  actionMatches,
  conversationTitle,
  matchLine,
  namesAPlace,
  type SearchSectionKey,
  searchSections,
} from "@/lib/search/match";
import {
  conversationSearchQueryOptions,
  drivenBy,
  fileSearchQueryOptions,
  isFiltered,
  NO_FILTERS,
  SEARCH_TRAITS,
  type SearchDriver,
  type SearchFilters,
  type SearchTrait,
  serverSearch,
  TRAIT_LABEL,
} from "@/lib/search/queries";
import { SESSIONS_TITLE } from "@/lib/sessions/paths";
import { chatOfPath } from "@/lib/sidebar-layout/panel-address";
import { SUPPORT_ACCESS_TITLE } from "@/lib/support-access/words";
import { SearchBotFilter } from "./search-bot-filter";
import { SEARCH_KEYWORDS } from "./search-keywords";
import { searchMenuEscape } from "./search-menu-escape";
import { useFrameOpeners } from "./search-menu-openers";
import { type SearchResult as Result, SearchOptions } from "./search-options";
import { type SavedSearch, useSaveSearchForBack } from "./search-return";

/**
 * THE NEW DESIGN'S SEARCH MENU (scenes `search` and `filterSearch`): the command palette's body while
 * the new design is on. One box over the page: "Search Bots, subthreads and files", a filter button,
 * and Close; under it the Bots, the actions, the conversations and the files the words find.
 *
 * With nothing typed it lists the four most recent conversations and the first actions (Chat with the
 * Bot the page is about, New Subthread, Inbox with its count, All routines, Explore Bots, Global
 * settings, that Bot's tasks). Words also find the design's other places (Settings' and Admin
 * settings' pages, a Bot's settings, Workspace, focus mode, New Bot), each only for whom it opens.
 * Words from two characters on search the server: the conversations by
 * their name, first and last message (their own name first), the Bots by name, the files by name.
 *
 * The filter button opens the filters, where the server reads them (`listFilters`): one Bot, who leads
 * (All, You, Bot), and Unread, For review, Pinned, Shared and Archived, each with the others and with
 * the words. A filter lists conversations, no Bots or files, but every action the words name still
 * shows. Closed, the filters stay as chips, each one press from gone.
 *
 * Navigation only, as the palette always is: every row opens something that already exists.
 */

/** How many conversations show with nothing typed and no filter, and then on each "Show more". */
const RECENT = 4;
const FIRST_LIMIT = 10;
const MORE = 15;
/** How many Bots a search shows before More Bots. */
const BOTS_FOUND = 8;
const ALL_BOTS = { id: "", name: "All Bots" };
const SEARCH_DEBOUNCE_MS = 250;

/** The search text, settled for a moment, so a request isn't sent for every keystroke. */
function useDebounced(value: string, ms: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** Explicit choices follow the result as earlier groups grow. More gives its place to the
 * first option after the last conversation, even when that page is still on the way. */
type Highlight = { id: string; after?: true; pointer?: true };

type Section = { key: string; heading?: string; results: Result[] };

type Action = {
  id: string;
  label: string;
  aliases?: readonly string[];
  icon: ComponentType<{ className?: string }>;
  count?: number;
  /** One of the first seven, listed with nothing typed. */
  first?: boolean;
  run: Result["run"];
};

/** A filter as its chip says it, and what removing it leaves. */
type Tag = { key: string; text: string; without: SearchFilters };

function tagsOf(
  filters: SearchFilters,
  botName: (id: string) => string | undefined,
  searching: boolean,
): Tag[] {
  const tags: Tag[] = [];
  if (filters.botId)
    tags.push({
      key: "bot",
      text: botName(filters.botId) ?? "One Bot",
      without: { ...filters, botId: undefined },
    });
  // The design's default is no chip; with words, a "You" the person picked narrows them, so shows.
  const leader = drivenBy(filters, searching);
  if (leader && (leader !== "you" || searching)) {
    const { driverPicked: _picked, ...rest } = filters;
    tags.push({
      key: "driver",
      text:
        leader === "all"
          ? "All subthreads"
          : leader === "bot"
            ? "Bot-led"
            : "Led by you",
      without: { ...rest, driver: "you" },
    });
  }
  for (const trait of filters.traits)
    tags.push({
      key: trait,
      text: TRAIT_LABEL[trait],
      without: {
        ...filters,
        traits: filters.traits.filter((one) => one !== trait),
      },
    });
  return tags;
}

export function SearchMenuBody({
  onClose,
  beforeNavigate,
  navigated,
  returnedTo,
}: {
  onClose: () => void;
  /** Closes what must close before a page opens (the phone's sidebar). */
  beforeNavigate: () => void;
  /** Set when a row opens something, so focus follows the new page rather than going back. */
  navigated: RefObject<boolean>;
  /** The search Back returned to (search-return.ts): opened as it was left. */
  returnedTo?: SavedSearch | null;
}) {
  const navigate = useNavigate();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const botField = useRef<HTMLButtonElement>(null);
  const [text, setText] = useState(returnedTo?.text ?? "");
  const [filters, setFilters] = useState<SearchFilters>(
    returnedTo?.filters ?? NO_FILTERS,
  );
  const [facetsOpen, setFacetsOpen] = useState(false);
  const [limit, setLimit] = useState(returnedTo?.limit ?? FIRST_LIMIT);
  const [active, setActive] = useState<Highlight | null>(
    returnedTo ? { id: returnedTo.active } : null,
  );
  /** Set once the filters are the person's: chosen, cleared, or brought back by Back. */
  const filtersChosen = useRef(Boolean(returnedTo));
  const saveForBack = useSaveSearchForBack();
  // With the magnifier and both buttons, the full hint clips on a 390px phone.
  const narrow = useMedia("(max-width: 409px)");
  // A new opening hasn't opened anything yet.
  useEffect(() => {
    navigated.current = false;
  }, [navigated]);

  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const personalOrder = usePersonalOrder();
  const serves = {
    listFilters: capabilities?.listFilters === true,
    personalOrder,
    searchWords: capabilities?.conversationSearchWords === true,
    subthreadList: capabilities?.subthreadList === true,
    subthreadSearch: capabilities?.subthreadSearch === true,
  };
  const fileSearch = capabilities?.fileSearch === true;
  // The server names the message a search found, and quotes it (`matchedMessage`).
  const serverQuotes = capabilities?.conversationActivityMessageId === true;
  // Only a server that reads the filters is offered them.
  const chosen = serves.listFilters ? filters : NO_FILTERS;
  const filtered = isFiltered(chosen);

  const trimmed = text.trim();
  const settled = useDebounced(trimmed, SEARCH_DEBOUNCE_MS);
  const settling = settled !== trimmed;
  const enough = isChannelSearchable(trimmed);
  const listed = useListedBot();

  // The Bot the page is about, for "Chat with" and its tasks: else the first the person pinned.
  const scope = useScopeFromUrl();
  const allBots = useQuery(agentListQueryOptions()).data;
  const myBots = useMemo(
    () =>
      listed.ready ? (allBots ?? []).filter((bot) => listed.shows(bot.id)) : [],
    [allBots, listed],
  );
  const pageBot =
    (scope.kind === "bot"
      ? myBots.find((bot) => bot.id === scope.botId)
      : undefined) ?? myBots.find((bot) => bot.pinned);
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const chatId = /^\/(?:channel|group)\/([^/]+)/.exec(pathname)?.[1];
  const reports = useOffersBugReports();

  const conversations = useInfiniteQuery({
    ...conversationSearchQueryOptions(serverSearch(settled, chosen, serves)),
    // One character is too few to search; with a filter the list is narrowed without the words.
    enabled: !settled || isChannelSearchable(settled) || filtered,
  });
  const bots = useBotPicks({
    query: !filtered && isChannelSearchable(settled) ? settled : "",
    shownFor: trimmed,
    untyped: "nothing",
    limit: BOTS_FOUND,
  });
  const files = useInfiniteQuery({
    ...fileSearchQueryOptions(settled),
    enabled: fileSearch && !filtered && isChannelSearchable(settled),
  });

  const go = (run: () => void) => (id: string) => {
    navigated.current = true;
    // Back to this page opens this search again, as it is now.
    saveForBack({ text, filters, active: id, limit });
    beforeNavigate();
    onClose();
    run();
  };
  const mainChats = useMainChats();
  const openMainChat = useOpenMainChat();
  const chatWith = (botId: string) =>
    mainChats
      ? void openMainChat.open(botId)
      : void navigate({ to: "/channel/new", search: { agent: botId } });
  const frame = useFrameOpeners();
  const plan = frame?.plan ?? null;
  const inboxCount = useInboxCount();
  const navigation = useNavigationItems().filter(isNavigationLink);
  // Who may open which of Settings' pages, as Settings' own navigation decides it (places.ts).
  const facts = useSectionFacts();
  const botAdmin = useBotAdmin();
  const planStatus = useQuery(planQueryOptions()).data;
  const noComputers = useNoBotComputers() === true;
  const filesOffered = useOffersConversationFiles();
  // The conversation open under the search, for its Files and links: never New chat's draft.
  const openChat = chatOfPath(pathname);
  const fromHere = { chat: chatId ?? null };
  const sectionOpen = (id: SettingsSection["id"]) => {
    const section = SETTINGS_SECTIONS.find((one) => one.id === id);
    return section !== undefined && sectionShown(section, facts);
  };
  // The payment company's page the plan's Add a card opens, for an admin whose Bots wait for a card.
  const addCardUrl =
    facts.admin && sectionOpen("billing") && organizationNeedsCard(planStatus)
      ? (planStatus?.addCardUrl ?? null)
      : null;
  const adminTitle =
    SETTINGS_SECTIONS.find((section) => section.id === "admin")?.title ??
    "Admin settings";
  /** One of the design's places, by its words in `SEARCH_KEYWORDS`. */
  const place = (
    id: keyof typeof SEARCH_KEYWORDS,
    label: string,
    icon: Action["icon"],
    run: () => void,
  ): Action => ({
    id,
    label,
    aliases: SEARCH_KEYWORDS[id],
    icon,
    run: go(run),
  });
  // A page the navigation lists, where the design puts it; none where this person can't open it.
  const placed = new Set<NavigationLink["id"]>();
  const page = (id: NavigationLink["id"]): Action[] => {
    const item = navigation.find((one) => one.id === id);
    if (!item) return [];
    placed.add(id);
    return [
      {
        id: `page-${item.id}`,
        // Headed "Admin settings" in the new design, as Settings' navigation names it.
        label: item.id === "admin" ? adminTitle : item.label,
        // The design's name for Connectors, "Global connectors", besides the navigation's words.
        aliases:
          item.id === "connections"
            ? [...(item.searchAliases ?? []), ...SEARCH_KEYWORDS.connections]
            : item.searchAliases,
        icon: item.icon,
        run: go(() => void navigate({ to: item.to })),
      },
    ];
  };

  // The design's actions, in its order; then the app's other pages, as today's palette lists them.
  const actions: Action[] = [
    ...(pageBot
      ? [
          {
            id: "chat",
            label: `Chat with ${pageBot.name}`,
            aliases: SEARCH_KEYWORDS.chat,
            icon: ListIcon.chat,
            first: true,
            run: go(() => chatWith(pageBot.id)),
          },
        ]
      : []),
    {
      id: "new",
      label: "New Subthread",
      aliases: SEARCH_KEYWORDS.new,
      icon: ChatIcon.newSubthread,
      first: true,
      run: go(
        () =>
          void navigate({
            to: "/channel/new",
            ...(pageBot ? { search: { agent: pageBot.id } } : {}),
          }),
      ),
    },
    {
      id: "inbox",
      label: "Inbox",
      aliases: SEARCH_KEYWORDS.inbox,
      icon: IconInbox,
      count: inboxCount || undefined,
      first: true,
      run: go(() => void navigate({ to: "/inbox" })),
    },
    {
      id: "routines",
      label: "All routines",
      aliases: SEARCH_KEYWORDS.routines,
      icon: ChatIcon.routines,
      first: true,
      run: go(() => void navigate({ to: "/routines" })),
    },
    {
      id: "bots",
      label: "Explore Bots",
      aliases: SEARCH_KEYWORDS.bots,
      icon: ListIcon.everyBot,
      first: true,
      run: go(() => void navigate({ to: "/bots" })),
    },
    {
      id: "settings",
      label: "Global settings",
      aliases: SEARCH_KEYWORDS.settings,
      icon: ChatIcon.globalSettings,
      first: true,
      run: go(() => void navigate({ to: "/settings" })),
    },
    ...(pageBot && plan
      ? [
          {
            id: "tasks",
            label: `${pageBot.name} tasks`,
            aliases: SEARCH_KEYWORDS.tasks,
            icon: ChatIcon.tasks,
            first: true,
            run: go(() =>
              plan.openTasks(
                { id: pageBot.id, name: pageBot.name },
                { chat: chatId ?? null },
              ),
            ),
          },
          {
            id: "bot-routines",
            label: `${pageBot.name} routines`,
            aliases: SEARCH_KEYWORDS["bot-routines"],
            icon: ChatIcon.routines,
            run: go(() =>
              plan.openRoutines(
                { id: pageBot.id, name: pageBot.name },
                { chat: chatId ?? null },
              ),
            ),
          },
          {
            id: "goals",
            label: "Goals",
            aliases: SEARCH_KEYWORDS.goals,
            icon: ChatIcon.goals,
            run: go(() =>
              plan.openGoals(
                { id: pageBot.id, name: pageBot.name },
                { chat: chatId ?? null },
              ),
            ),
          },
          place("proactivity", "Proactivity", IconBell, () =>
            plan.openProactivity(
              { id: pageBot.id, name: pageBot.name },
              fromHere,
            ),
          ),
        ]
      : []),
    /*
     * The design's other places, in its order (`commandLinks`), each where this app has it and only
     * for whom it opens: the page's own check, or the one its row in Settings makes. Its Projects are
     * left out (not in OpenBot), and so are First sign-in, Bot orbs and Preview controls (the
     * prototype's own) and Teach a Bot (recordings are out of scope).
     */
    place("home", "Home", IconHome, () => void navigate({ to: "/" })),
    ...(frame
      ? [place("workspace", "Workspace", IconWorkspace, frame.openWorkspace)]
      : []),
    ...page("artifacts"),
    ...(sectionOpen("billing")
      ? [
          place(
            "billing",
            "Billing",
            IconCreditCard,
            () => void navigate({ to: "/settings/billing" }),
          ),
        ]
      : []),
    place(
      "usage",
      "Usage",
      IconAnalytics,
      () => void navigate({ to: "/settings/usage" }),
    ),
    ...page("connections"),
    // The plan's own card button (Billing's), for an admin whose Bots wait for a card.
    ...(planStatus && addCardUrl
      ? [
          place("add-card", cardAction(planStatus), IconCreditCard, () =>
            window.location.assign(addCardUrl),
          ),
        ]
      : []),
    place(
      "import",
      "Import",
      IconDownload,
      () => void navigate({ to: "/settings/import" }),
    ),
    place(
      "help",
      "Help",
      IconHelpCircle,
      () => void navigate({ to: "/settings/help" }),
    ),
    /*
     * Report a bug, as today's palette and account menu offer it: from the page under the search, so
     * the report says where it happened. Not where whoever runs this OpenBot switched reports off.
     */
    ...(reports
      ? [
          {
            id: "report-a-bug",
            label: "Report a bug",
            aliases: SEARCH_KEYWORDS["report-a-bug"],
            icon: IconBug,
            run: go(
              () =>
                void navigate({
                  to: "/report-a-bug",
                  search: reportedFrom(pathname),
                }),
            ),
          },
        ]
      : []),
    // An admin's, as Admin settings lists them: Monthly spend and Support access where Bot admin is.
    ...(facts.admin && botAdmin
      ? [
          place(
            "spend",
            "Monthly spend",
            IconChartPie,
            () => void navigate({ to: "/admin/spend" }),
          ),
          place(
            "support-access",
            SUPPORT_ACCESS_TITLE,
            IconLifebuoy,
            () => void navigate({ to: "/admin/support-access" }),
          ),
        ]
      : []),
    ...page("admin"),
    place(
      "notifications",
      "Notifications",
      IconBell,
      () => void navigate({ to: "/settings/notifications" }),
    ),
    place(
      "approvals",
      "Approvals",
      IconShieldTick,
      () => void navigate({ to: "/settings/approvals" }),
    ),
    place(
      "providers",
      AI_PROVIDERS_TITLE,
      IconSparkles,
      () => void navigate({ to: "/settings/providers" }),
    ),
    place(
      "sessions",
      SESSIONS_TITLE,
      IconDevices,
      () => void navigate({ to: "/settings/sessions" }),
    ),
    // Organization's Your invitations: where there is an organization to be invited to.
    ...(sectionOpen("organization")
      ? [
          place(
            "invitations",
            "Invitations",
            IconMail,
            () => void navigate({ to: "/invitations" }),
          ),
        ]
      : []),
    place(
      "every-bot",
      "Every Bot",
      IconStack2,
      () => void navigate({ to: "/settings/every-bot" }),
    ),
    ...(pageBot && frame
      ? [
          place("bot-settings", `${pageBot.name} settings`, IconSettings, () =>
            frame.openBotSettings(
              { id: pageBot.id, name: pageBot.name },
              chatId ?? null,
            ),
          ),
        ]
      : []),
    ...page("skills"),
    ...(pageBot && frame
      ? [
          place("bot-plugins", "Plugins", IconPlug, () =>
            frame.openBotPlugins(
              { id: pageBot.id, name: pageBot.name },
              chatId ?? null,
            ),
          ),
        ]
      : []),
    ...page("memory"),
    // The open conversation's, as its head's button: not at Home, where none is open.
    ...(frame && openChat && filesOffered
      ? [
          place("files", "Files and links", IconFiles, () =>
            frame.openFiles(
              openChat,
              scope.kind === "bot" ? scope.botId : null,
            ),
          ),
        ]
      : []),
    ...(frame && pageBot && !noComputers
      ? [
          place("computer", "Computer", IconDeviceDesktop, () =>
            frame.openComputer(
              { id: pageBot.id, name: pageBot.name },
              chatId ?? null,
            ),
          ),
        ]
      : []),
    ...(frame?.focusMode.offered
      ? [
          place(
            "focus-mode",
            frame.focusMode.on ? "Exit focus mode" : "Enter focus mode",
            IconLayoutSidebar,
            frame.focusMode.toggle,
          ),
        ]
      : []),
    // Listed in Help in the new design, where Mod+/ opens them (app-hotkeys.tsx).
    place(
      "shortcuts",
      "Keyboard shortcuts",
      IconKeyboard,
      () =>
        void navigate({
          to: "/settings/help",
          hash: KEYBOARD_SHORTCUTS_SECTION,
        }),
    ),
    place("new-bot", "New Bot", IconPlus, () => openBotMaker()),
    // Any other page the navigation lists and the design doesn't place: at the end.
    ...navigation
      .filter(
        (item) =>
          !["/bots", "/routines", "/settings", "/inbox"].includes(item.to) &&
          !placed.has(item.id),
      )
      .flatMap((item) => page(item.id)),
  ];

  const botName = (botId: string) =>
    myBots.find((bot) => bot.id === botId)?.name;
  // Opened from a Bot's chat: narrowed to that Bot, its chip one press from every Bot. Once, and
  // never over filters the person chose or Back brought back. The page's Bot is read from the
  // server, so this waits for it.
  const scopeBot =
    scope.kind === "bot" && serves.listFilters && botName(scope.botId)
      ? scope.botId
      : undefined;
  useEffect(() => {
    if (!scopeBot || filtersChosen.current) return;
    filtersChosen.current = true;
    setFilters({ ...NO_FILTERS, botId: scopeBot });
  }, [scopeBot]);
  const tags = serves.listFilters ? tagsOf(filters, botName, enough) : [];
  // Who leads what the words find: not set while the design's default gives way to words.
  const leader = drivenBy(filters, enough);

  /*
   * A filter narrows the conversations, never what the words name: an action they match shows with
   * any filter on (over a Bot's chat the search opens narrowed to it, and "bug" must still offer
   * Report a bug). With nothing typed, a filter lists its conversations only, as the design does.
   */
  const shownActions = actions.filter((action) =>
    trimmed ? actionMatches(action, trimmed) : !filtered && action.first,
  );
  const actionResults: Result[] = shownActions.map((action) => {
    const Icon = action.icon;
    return {
      id: `action-${action.id}`,
      label: action.label,
      media: <Icon aria-hidden="true" className="search-menu-icon" />,
      count: action.count,
      run: action.run,
    };
  });

  const botResults: Result[] =
    !filtered && enough
      ? (bots.bots ?? []).map((bot) => ({
          id: `bot-${bot.id}`,
          label: bot.name,
          detail: "Open chat",
          media: (
            <span aria-hidden="true" className="contents">
              <AbstractAvatar
                finish={bot.finish}
                name={bot.name}
                seed={bot.avatarSeed}
                size={18}
              />
            </span>
          ),
          run: go(() =>
            mainChats
              ? chatWith(bot.id)
              : void navigate({
                  to: "/bots/$agentId",
                  params: { agentId: bot.id },
                }),
          ),
        }))
      : [];

  // A word of one character finds no conversation unless a filter narrows the list.
  const listsConversations = !trimmed || enough || filtered;
  /*
   * What every search covers (shared/search-covers.ts): the Bots, then every conversation, main
   * chats and subthreads alike. A main chat whose Bot is listed above already opens from that Bot's
   * row: listed once.
   */
  const found = searchResults({
    bots: botResults.length > 0 ? (bots.bots ?? []) : [],
    conversations: (listsConversations && !settling
      ? (conversations.data ?? [])
      : []
    ).filter((channel) => listed.ready && listed.showsConversation(channel)),
    botIdsOf: (channel) => channel.agentIds,
  }).conversations;
  const shownLimit = trimmed || filtered ? limit : RECENT;
  const conversationRows = found.slice(0, shownLimit);
  // During debounce the query still belongs to the previous words. Filling its now empty
  // visible rows would request every old page until the new words settled.
  const canPage = !settling && (enough || filtered);
  const moreConversations =
    canPage &&
    (found.length > shownLimit ||
      (conversations.hasNextPage && !conversations.isError));
  // One Show more can cross a page boundary. A failed continuation waits for Retry.
  useEffect(() => {
    if (
      canPage &&
      found.length < shownLimit &&
      conversations.hasNextPage &&
      !conversations.isFetching &&
      !conversations.isError
    )
      void conversations.fetchNextPage();
  });
  const conversationResults: Result[] = conversationRows.map((channel) => {
    const archived = Boolean(channel.archivedAt);
    // The message the words were found in, where the server can name it: it opens there.
    const at = trimmed ? channel.matchedMessage?.id : undefined;
    return {
      id: `conversation-${channel.id}`,
      // What the sidebar calls it: a main chat "Chat with {Bot}", by the Bot's name as listed now.
      label: conversationTitle(channel, conversationBotNames(channel, myBots)),
      detail:
        (archived ? "Archived · " : "") +
        (trimmed ? matchLine(channel, trimmed, serverQuotes) : channel.name),
      media: archived ? (
        <ListIcon.archive aria-hidden="true" className="search-menu-icon" />
      ) : (
        <ListIcon.chat aria-hidden="true" className="search-menu-icon" />
      ),
      /*
       * At the message the words were in, marked, as Slack opens a search hit (`conversationAt`: a
       * group's page is reached through the channel page's redirect, its hash kept). Found by what
       * it is called, or where the message can't be named, it opens as it always has.
       */
      run: go(() =>
        at
          ? void navigate(conversationAt(channel.id, at))
          : void navigate({
              to: opensAsGroup(channel)
                ? "/group/$channelId"
                : "/channel/$channelId",
              params: { channelId: channel.id },
            }),
      ),
    };
  });
  const moreResults: Result[] = moreConversations
    ? [
        {
          id: "more-conversations",
          label: "Show more conversations",
          media: (
            <ListIcon.choose aria-hidden="true" className="search-menu-icon" />
          ),
          run: () => {
            // The row listed just before More: the next page's first row takes its place after it.
            const last =
              results[
                results.findIndex((one) => one.id === "more-conversations") - 1
              ];
            if (last) setActive({ id: last.id, after: true });
            setLimit((shown) => shown + MORE);
          },
        },
      ]
    : [];

  const fileResults: Result[] =
    fileSearch && !filtered && enough && !settling
      ? (files.data ?? []).map((file) => ({
          id: `file-${file.conversationId}-${file.id}`,
          label: file.title,
          detail: file.conversationTitle,
          media: <IconFile aria-hidden="true" className="search-menu-icon" />,
          // Opens its conversation at the message it came in, marked (`conversationAt`).
          run: go(
            () =>
              void navigate(
                conversationAt(file.conversationId, file.messageId),
              ),
          ),
        }))
      : [];

  const direct = namesAPlace(
    trimmed,
    actions.map((action) => action.label),
  );
  const headings: Record<SearchSectionKey, string | undefined> = {
    bots: SEARCH_GROUPS.bots,
    actions: trimmed ? "Actions" : undefined,
    named: SEARCH_GROUPS.conversations,
    conversations: trimmed || filtered ? SEARCH_GROUPS.conversations : "Recent",
    files: "Files and artifacts",
  };
  // What the words name before what only holds them in its messages (`searchSections`).
  const sections: Section[] = searchSections(trimmed, direct, {
    bots: botResults,
    actions: actionResults,
    conversations: conversationResults,
    more: moreResults,
    files: fileResults,
  }).map((section) => ({ ...section, heading: headings[section.key] }));
  const results = sections.flatMap((section) => section.results);

  const chosenIndex = active
    ? results.findIndex((result) => result.id === active.id)
    : -1;
  const shown =
    chosenIndex < 0
      ? 0
      : Math.min(chosenIndex + (active?.after ? 1 : 0), results.length - 1);
  const activeResult = results[shown];
  // Back to the top whenever the words or the filters change, so Enter opens the best match; not on
  // opening, where a search Back returned to keeps its highlighted row.
  const searched = useRef({ trimmed, filters });
  useEffect(() => {
    if (
      searched.current.trimmed === trimmed &&
      searched.current.filters === filters
    )
      return;
    searched.current = { trimmed, filters };
    setActive(null);
  }, [trimmed, filters]);

  const activeOption = activeResult ? `${id}-${activeResult.id}` : undefined;
  useLayoutEffect(() => {
    if (!activeOption || active?.pointer) return;
    const choice = document.getElementById(activeOption);
    const view = choice?.closest<HTMLElement>(".search-menu-matches");
    if (!choice || !view) return;
    const reveal = () => {
      // More Bots and Retry live outside the list. While one is focused, its
      // position takes priority over the option named by the search field.
      const button = document.activeElement;
      if (button instanceof HTMLButtonElement && view.contains(button)) {
        button.scrollIntoView?.({ block: "nearest" });
        return;
      }
      if (shown === 0) view.scrollTop = 0;
      else choice.scrollIntoView?.({ block: "nearest" });
    };
    reveal();
    // The scroller binds after the first layout on Back, and changes height with the
    // filters, the phone keyboard and the viewport. A wheel scroll alone must stay put.
    if (typeof ResizeObserver === "undefined") return;
    const input = field.current;
    input?.addEventListener("focus", reveal);
    let frame = 0;
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      // Reveal after the rows have measured the new layout.
      frame = requestAnimationFrame(reveal);
    });
    resized.observe(view);
    resized.observe(choice);
    return () => {
      input?.removeEventListener("focus", reveal);
      cancelAnimationFrame(frame);
      resized.disconnect();
    };
  }, [active, activeOption, shown]);

  const searchPending =
    listsConversations &&
    (settling || conversations.isPending || conversations.isFetching);
  const searchFailed = listsConversations && !settling && conversations.isError;
  const answered =
    !settling &&
    conversations.isSuccess &&
    (!enough || filtered || bots.bots !== undefined);
  const empty = results.length === 0 && answered && !searchFailed;
  const emptyText = filtered
    ? "No conversations match these filters."
    : enough
      ? "No matches. Try another word or change the filters."
      : "Type at least two characters.";
  const status = searchFailed
    ? loadFailureText(conversations.error, "Couldn't search conversations.")
    : searchPending && !conversationRows.length
      ? "Searching conversations…"
      : empty
        ? emptyText
        : `${results.length} ${results.length === 1 ? "result" : "results"}`;

  const expand = (open: boolean) => {
    setFacetsOpen(open);
    queueMicrotask(() =>
      (open ? botField.current : field.current)?.focus({ preventScroll: true }),
    );
  };
  // Escape closes the filters first, then the menu.
  useEffect(() => {
    searchMenuEscape.current = () => {
      if (!facetsOpen) return false;
      expand(false);
      return true;
    };
    return () => {
      searchMenuEscape.current = null;
    };
  });
  const change = (next: SearchFilters) => {
    filtersChosen.current = true;
    setFilters(next);
    setLimit(FIRST_LIMIT);
  };
  const toggleTrait = (trait: SearchTrait, on: boolean) =>
    change({
      ...filters,
      traits: on
        ? SEARCH_TRAITS.filter(
            (one) => one === trait || filters.traits.includes(one),
          )
        : filters.traits.filter((one) => one !== trait),
    });
  const traits = SEARCH_TRAITS.filter(
    (trait) => trait !== "archived" || personalOrder,
  );
  const showLabel =
    filtered && !conversations.hasNextPage && conversations.isSuccess
      ? `Show ${found.length} ${found.length === 1 ? "conversation" : "conversations"}`
      : "Show results";

  const moveTo = (index: number) => {
    const result = results[index];
    if (result) setActive({ id: result.id });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An input method's Enter picks a character; it isn't this menu's.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveTo(results.length ? (shown + 1) % results.length : 0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveTo(
        results.length ? (shown - 1 + results.length) % results.length : 0,
      );
    } else if (event.key === "Home" && results.length) {
      event.preventDefault();
      moveTo(0);
    } else if (event.key === "End" && results.length) {
      event.preventDefault();
      moveTo(results.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      activeResult?.run(activeResult.id);
    }
  };

  const placeholder = tags.length
    ? "Search conversations"
    : narrow
      ? "Search OpenBot"
      : "Search Bots, subthreads and files";

  return (
    // No entrance and no backdrop fade: the menu is opened from the keyboard many times a day.
    <DialogContent
      className="search-menu"
      data-search-menu=""
      finalFocus={() => !navigated.current}
      initialFocus={field}
      overlayClassName="search-menu-backdrop bg-backdrop transition-none supports-backdrop-filter:backdrop-blur-none"
      showCloseButton={false}
    >
      <DialogTitle className="sr-only">Search</DialogTitle>
      <DialogDescription className="sr-only">
        Find a Bot, a conversation or a file, or open a page. Conversations are
        searched by their names and first and last messages.
      </DialogDescription>
      <div className="search-menu-lookup">
        <SearchInput
          aria-activedescendant={activeOption}
          aria-autocomplete="list"
          aria-controls={`${id}-list`}
          aria-expanded="true"
          aria-label="Search OpenBot"
          autoComplete="off"
          className="search-menu-field"
          onChange={(event) => {
            setText(event.target.value);
            setLimit(FIRST_LIMIT);
          }}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          ref={field}
          role="combobox"
          spellCheck={false}
          value={text}
        >
          <InputGroupAddon className="search-menu-glass">
            <IconSearch aria-hidden="true" />
          </InputGroupAddon>
        </SearchInput>
        {serves.listFilters ? (
          <button
            aria-controls={`${id}-facets`}
            aria-expanded={facetsOpen}
            aria-label="Filter conversations"
            className="search-menu-button"
            data-filtered={tags.length > 0 ? "" : undefined}
            onClick={() => expand(!facetsOpen)}
            title="Filter conversations"
            type="button"
          >
            <ListIcon.filter aria-hidden="true" />
          </button>
        ) : null}
        <button
          aria-label="Close"
          className="search-menu-button"
          onClick={onClose}
          title="Close"
          type="button"
        >
          <ListIcon.close aria-hidden="true" />
        </button>
      </div>
      {serves.listFilters ? (
        // biome-ignore lint/a11y/useSemanticElements: a group of fieldsets, as the design names it.
        <div
          aria-label="Conversation filters"
          className="search-menu-facets"
          hidden={!facetsOpen}
          id={`${id}-facets`}
          role="group"
        >
          <div className="search-menu-scope">
            <div className="search-menu-bot">
              <SearchBotFilter
                all={ALL_BOTS}
                searchLabel="Search Bots"
                bots={myBots}
                trigger={botField}
                value={filters.botId}
                onChange={(botId) => change({ ...filters, botId })}
              />
            </div>
            {personalOrder ? (
              <fieldset className="search-menu-leader">
                <legend>Led by</legend>
                {(
                  [
                    ["all", "All"],
                    ["you", "You"],
                    ["bot", "Bot"],
                  ] as const
                ).map(([value, label]) => (
                  <Choice
                    checked={leader === value}
                    key={value}
                    label={label}
                    name={`${id}-leader`}
                    onChange={() =>
                      change({
                        ...filters,
                        driver: value as SearchDriver,
                        driverPicked: true,
                      })
                    }
                    type="radio"
                  />
                ))}
              </fieldset>
            ) : null}
          </div>
          <fieldset className="search-menu-traits">
            <legend className="sr-only">Show only</legend>
            {traits.map((trait) => (
              <Choice
                checked={filters.traits.includes(trait)}
                key={trait}
                label={TRAIT_LABEL[trait]}
                onChange={(on) => toggleTrait(trait, on)}
                type="checkbox"
              />
            ))}
          </fieldset>
          <div className="search-menu-facet-actions">
            <button
              disabled={tags.length === 0}
              onClick={() => {
                change(NO_FILTERS);
                botField.current?.focus({ preventScroll: true });
              }}
              type="button"
            >
              Reset
            </button>
            <button
              className="search-menu-use"
              onClick={() => expand(false)}
              type="button"
            >
              {showLabel}
            </button>
          </div>
        </div>
      ) : null}
      {!facetsOpen && tags.length > 0 ? (
        // biome-ignore lint/a11y/useSemanticElements: the chips are buttons, grouped under one name.
        <div aria-label="Filters" className="search-menu-applied" role="group">
          {tags.map((tag) => (
            <button
              aria-label={`Remove filter, ${tag.text}`}
              key={tag.key}
              onClick={() => {
                change(tag.without);
                field.current?.focus({ preventScroll: true });
              }}
              type="button"
            >
              {tag.text}
              <ListIcon.close aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
      {/* Said once per change, never per row. */}
      <p aria-live="polite" className="sr-only" role="status">
        {status}
      </p>
      <div className="search-menu-matches" {...SCROLL_ROOT}>
        <div aria-label="Results" id={`${id}-list`} role="listbox">
          {sections.map((section) => (
            // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox, as ARIA spells it.
            <div aria-label={section.heading} key={section.key} role="group">
              {section.heading ? (
                <div className="search-menu-subhead" role="presentation">
                  {section.heading}
                </div>
              ) : null}
              <SearchOptions
                id={id}
                active={activeResult}
                results={section.results}
                onHover={(id) => setActive({ id, pointer: true })}
              />
            </div>
          ))}
        </div>
        <Notes
          field={field}
          botsFailed={
            !filtered && enough && bots.error && !bots.bots ? bots.error : null
          }
          botsMore={!filtered && enough && bots.hasMore}
          botsLoadingMore={bots.loadingMore}
          empty={empty ? emptyText : null}
          failed={searchFailed ? conversations.error : null}
          onMoreBots={bots.loadMore}
          onRetry={() =>
            conversations.isFetchNextPageError
              ? void conversations.fetchNextPage()
              : void conversations.refetch()
          }
          onRetryBots={bots.retry}
          pending={searchPending && !conversationRows.length && !!trimmed}
        />
      </div>
    </DialogContent>
  );
}

/** A filter choice: the design's pill, a real radio or checkbox under it. */
function Choice({
  type,
  name,
  label,
  checked,
  onChange,
}: {
  type: "radio" | "checkbox";
  name?: string;
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="search-menu-choice">
      <input
        checked={checked}
        name={name}
        onChange={(event) => onChange(event.target.checked)}
        type={type}
        value={label}
      />
      <span>{label}</span>
    </label>
  );
}

/** What the list says outside its rows: a failed search with Retry, more Bots, nothing found. */
function Notes({
  field,
  pending,
  failed,
  empty,
  botsFailed,
  botsMore,
  botsLoadingMore,
  onRetry,
  onRetryBots,
  onMoreBots,
}: {
  field: RefObject<HTMLInputElement | null>;
  pending: boolean;
  failed: unknown;
  empty: string | null;
  botsFailed: unknown;
  botsMore: boolean;
  botsLoadingMore: boolean;
  onRetry: () => void;
  onRetryBots: () => void;
  onMoreBots: () => void;
}) {
  // A keyboard user can keep pressing More Bots. Once it or Retry goes
  // away, return focus only if the person was still on that button.
  const restoreInput = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        if (document.activeElement === button)
          field.current?.focus({ preventScroll: true });
      };
    },
    [field],
  );
  return (
    <>
      {botsFailed ? (
        <div className="search-menu-note">
          <p>{loadFailure(botsFailed, "Couldn't search your Bots.")}</p>
          <button ref={restoreInput} onClick={onRetryBots} type="button">
            Retry
          </button>
        </div>
      ) : botsMore ? (
        <div className="search-menu-note">
          <button
            ref={restoreInput}
            aria-disabled={botsLoadingMore || undefined}
            onClick={botsLoadingMore ? undefined : onMoreBots}
            type="button"
          >
            {botsLoadingMore ? "Loading…" : "More Bots"}
          </button>
        </div>
      ) : null}
      {failed ? (
        <div className="search-menu-note">
          <p>{loadFailure(failed, "Couldn't search conversations.")}</p>
          <button ref={restoreInput} onClick={onRetry} type="button">
            Retry
          </button>
        </div>
      ) : pending ? (
        <p className="search-menu-empty">Searching conversations…</p>
      ) : empty ? (
        <p className="search-menu-empty">{empty}</p>
      ) : null}
    </>
  );
}
