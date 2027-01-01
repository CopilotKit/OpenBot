import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { waitingAcross } from "@/components/bot-profile/attention";
import {
  IconBell,
  IconBulb,
  IconChevronDown,
  IconMenu2,
  IconMessageCircle,
  IconSquareCheck,
  IconTable,
  IconTriangleSquareCircle,
} from "@/components/icons";
import { SkinHeadSlot } from "@/components/redesign-shell/head-slot";
import { useMedia, useShell } from "@/components/redesign-shell/shell-state";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { useBotAttention } from "@/lib/channels/unread";
import { finishAttributes } from "@/lib/finish";
import { appConfig } from "@/lib/generated/application-config";
import { useInboxCount } from "@/lib/inbox/queries";
import { loadFailureText } from "@/lib/load-failure";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { cn } from "@/lib/utils";
import type { SkinVariant } from "../types";
import { BotsSheet } from "./bots-sheet";
import { useFuseCentre } from "./centre";
import { chooseBot } from "./chosen-bot";
import { type FuseTab, inColumn, statusLine, tabFor } from "./model";
import { setFuseSheet, useFuseSheet } from "./sheet-store";
import { type FuseIcon, RoundButton } from "./ui";
import { FuseMenu } from "./variant-menu";

/** The deployment's own name, from its brand.yaml: the name OpenBot's sidebar shows. */
const PRODUCT = appConfig.brand.productName;

/** Wide enough for a conversation's row of tools beside OpenFuse's centred Bot. */
const FUSE_ROOMY = "(min-width: 1200px)";

/**
 * THE BOT AT THE CENTRE, BETWEEN WHAT THE BAR HOLDS. The bar's right side (the page's tools and the
 * bell) is measured, and both sides keep that much room (`--fuse-side`), so the Bot is centred and
 * its name and status shorten to fit between them, as a phone's navigation bar shortens a title
 * between its buttons rather than move it or run it under them.
 */
function useSideRoom() {
  const header = useRef<HTMLElement>(null);
  const side = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = header.current;
    const end = side.current;
    if (!bar || !end) return;
    const measure = () =>
      bar.style.setProperty(
        "--fuse-side",
        `${end.getBoundingClientRect().width}px`,
      );
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(end);
    return () => watch.disconnect();
  }, []);
  return { header, side };
}

const TABS: { id: FuseTab; label: string; icon: FuseIcon }[] = [
  { id: "chat", label: "Chat", icon: IconMessageCircle },
  { id: "activity", label: "Activity", icon: IconTable },
  { id: "ideas", label: "Ideas", icon: IconBulb },
  { id: "goals", label: "Routines", icon: IconSquareCheck },
  { id: "apps", label: "Connectors", icon: IconTriangleSquareCircle },
];

/**
 * OPENFUSE IN THE NEW DESIGN: the new design's frame, with one Bot at the centre.
 *
 * No rails: the header's round menu button reaches the centre Bot's subthreads and every Bot through
 * the new design's own lists in its side panel, and OpenBot's navigation list beside them. The centre
 * Bot's avatar, name and what it is doing sit in the middle of the header and open the Bots sheet,
 * which chooses the centre Bot (remembered per person; talking to a Bot puts it at the centre). The
 * bell opens Inbox, with the dot while something is for review. A floating pill of five tabs sits at
 * the foot: Chat (the centre Bot's main chat), Activity, Ideas, Routines and Connectors.
 *
 * The tabs' own screens sit in OpenFuse's 760px column; every other page, and a conversation with its
 * Bot's computer or settings open, keeps the width the page gives itself. The pages, the message box
 * and the side panel are the new design's; OpenFuse keeps its type, pills and bubble corners
 * (variant.css). It opens no connection of its own: the frame's one live connection serves it.
 */
export const openfuseVariant: SkinVariant = {
  rails: "hidden",
  ownsPhoneTabs: true,
  // The centre Bot heads its main chat: the chat's own head keeps only its tools.
  names: "bot",
  column: (pathname, search) =>
    inColumn(pathname, search.watch === true || search.settings === true)
      ? "column"
      : "page",
  Top: FuseTop,
  Bottom: FuseBottom,
};

function usePathname() {
  return useRouterState({ select: (state) => state.location.pathname });
}

/** OpenBot's own "a Bot needs you" mark, worn as OpenFuse's dot: something waits, or is unread. */
function NeedsYouDot() {
  const bots = useBotAttention() ?? [];
  const waiting = waitingAcross(bots);
  const label =
    waiting > 0
      ? `${waiting} ${waiting === 1 ? "thing needs" : "things need"} you`
      : bots.some((bot) => bot.unread > 0)
        ? "Unread messages"
        : bots.some((bot) => bot.items > 0)
          ? "Proactivity found something"
          : null;
  if (!label) return null;
  return (
    <span
      aria-label={label}
      className="pointer-events-none absolute top-[7px] right-[9px] size-1.5 rounded-full bg-[var(--openfuse-accent)]"
      role="img"
    />
  );
}

function FuseTop() {
  const pathname = usePathname();
  const navigate = useNavigate();
  const { bot, roster, userId, onScreenBot } = useFuseCentre();
  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const attention = useQuery(botAttentionQueryOptions());
  const forReview = useInboxCount() ?? 0;
  const mainChat = useOpenMainChat();
  const sheet = useFuseSheet();
  const { small } = useShell();
  /*
   * The Bot stays at the centre, so the page's tools have half the bar less the Bot's room. A
   * conversation's row of tools fits there only on a wide screen; narrower, it keeps its own head
   * under the bar (`few`, head-slot.tsx), as on a phone.
   */
  const roomy = useMedia(FUSE_ROOMY);
  const room = useSideRoom();

  // Talking to a Bot puts it at the centre, and it stays there after the conversation closes.
  useEffect(() => {
    if (
      userId &&
      onScreenBot &&
      agents.data?.some((agent) => agent.id === onScreenBot)
    ) {
      chooseBot(userId, onScreenBot);
    }
  }, [userId, onScreenBot, agents.data]);

  // A sheet belongs to the screen it was opened on, and goes with the frame.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on navigation, by design.
  useEffect(() => {
    setFuseSheet(null);
  }, [pathname]);
  useEffect(() => () => setFuseSheet(null), []);

  // What waits on the person is Inbox in the new design, asked for from a screen or the bell alike.
  useEffect(() => {
    if (sheet !== "notifications") return;
    setFuseSheet(null);
    void navigate({ to: "/inbox" });
  }, [sheet, navigate]);

  const status = statusLine({
    attention: attention.data?.find((entry) => entry.botId === bot?.id),
    channels: channels.data,
    agentId: bot?.id,
  });
  const close = () => setFuseSheet(null);
  const openMainChat = (botId: string) => openChat(mainChat, botId);

  return (
    <div
      className="mx-auto w-full max-w-[760px] shrink-0"
      data-desktop-drag=""
      data-openfuse-chrome="top"
      data-openfuse-tab={tabFor(pathname) ?? "none"}
      {...(bot ? finishAttributes(bot.avatarSeed, bot.finish) : {})}
    >
      {/* The window's title bar in OpenBot Desktop on macOS: a press on it outside its buttons
          moves the window (`data-desktop-drag`, read by the desktop on macOS only). */}
      {/*
       * Three columns, the two sides always as wide as each other and never narrower than the
       * right side's buttons (`useSideRoom`), so the Bot is at the centre whatever the page puts in
       * the bar (`SkinHeadSlot`, head-slot.tsx): the menu, the Bot, then the page's tools and the bell.
       */}
      <header
        className="relative mx-5 grid h-[122px] shrink-0 grid-cols-[minmax(var(--fuse-side,0px),1fr)_minmax(0,auto)_minmax(var(--fuse-side,0px),1fr)] items-start min-[900px]:h-[146px]"
        data-desktop-drag="deep"
        ref={room.header}
      >
        {/* The menu's room in the first column; the menu sits over it, placed from the header's edge. */}
        <span aria-hidden="true" className="w-11" />
        <div className="absolute top-4 left-0" data-openfuse-menu="">
          <RoundButton
            aria-expanded={sheet === "menu"}
            icon={IconMenu2}
            label="Open conversations and menu"
            onClick={() => setFuseSheet("menu")}
          >
            <NeedsYouDot />
          </RoundButton>
        </div>
        <div className="pointer-events-none flex min-w-0 max-w-[min(360px,55vw)] flex-col items-center pt-0.5 min-[900px]:pt-3.5">
          <button
            aria-label={
              bot ? `${bot.name}, ${status}. Switch Bot` : "Choose a Bot"
            }
            className="group pointer-events-auto flex max-w-full flex-col items-center gap-px rounded-2xl outline-none transition-opacity active:opacity-65 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
            onClick={() => setFuseSheet("bots")}
            type="button"
          >
            {/*
             * The Bot's one orb, in the finish it saved, as every other place in the new design draws
             * it (`BotOrb`); with no Bot yet, the deployment's own mark.
             */}
            <span className="mt-1 mb-1 flex size-11 items-center justify-center min-[900px]:size-[52px] [&>[role=img]]:size-full! [&_svg]:size-full">
              {bot ? (
                <BotOrb
                  finish={bot.finish}
                  name={bot.name}
                  seed={bot.avatarSeed}
                  size={52}
                />
              ) : (
                <OpenBotOrb size="100%" />
              )}
            </span>
            <span className="openfuse-name flex max-w-full items-center gap-1 font-semibold text-[16px] text-foreground tracking-[-0.4px]">
              <span className="truncate">{bot?.name ?? PRODUCT}</span>
              <IconChevronDown
                aria-hidden="true"
                className="size-3 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100 motion-reduce:transition-none"
                stroke={2.2}
              />
            </span>
            <span
              className="mb-1.5 max-w-full truncate text-[11px] text-muted-foreground"
              data-testid="openfuse-status"
            >
              {/* A read that failed is said, never drawn as having no Bots. */}
              {bot
                ? status
                : roster.pending
                  ? ""
                  : roster.failed
                    ? loadFailureText(roster.failed, "Couldn't load your Bots.")
                    : "No Bots yet"}
            </span>
          </button>
        </div>
        <div
          className="relative top-4 flex items-center gap-2 justify-self-end"
          ref={room.side}
        >
          {/*
           * The page's head tools (Home's Workspace and Search, a conversation's tools, Settings'
           * search). A phone's bar has room beside the centred Bot for a few only, so a
           * conversation's head keeps its row of tools there (head-slot.tsx).
           */}
          <SkinHeadSlot className="gap-1" few={small || !roomy} />
          <Link
            aria-current={pathname === "/inbox" ? "page" : undefined}
            aria-label={
              forReview > 0 ? `Inbox, ${forReview} for review` : "Inbox"
            }
            className="relative flex size-11 shrink-0 items-center justify-center rounded-full bg-card text-foreground outline-none transition-colors hover:bg-[var(--openfuse-pressed)] focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
            to="/inbox"
          >
            <IconBell className="size-5" stroke={1.8} />
            {forReview > 0 ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-[7px] right-[9px] size-1.5 rounded-full bg-[var(--openfuse-accent)]"
              />
            ) : null}
          </Link>
        </div>
      </header>
      <ChatFailure error={mainChat.error} />
      {sheet === "menu" ? (
        <FuseMenu onClose={close} openMainChat={openMainChat} />
      ) : null}
      {sheet === "bots" ? (
        <BotsSheet onClose={close} openChat={openMainChat} />
      ) : null}
    </div>
  );
}

function FuseBottom() {
  const pathname = usePathname();
  const tab = tabFor(pathname);
  const { bot } = useFuseCentre();
  const mainChat = useOpenMainChat();
  return (
    <div
      className="mx-auto w-full max-w-[760px] shrink-0"
      data-openfuse-chrome="bottom"
      {...(bot ? finishAttributes(bot.avatarSeed, bot.finish) : {})}
    >
      <ChatFailure error={mainChat.error} />
      <nav
        aria-label={PRODUCT}
        className="flex shrink-0 justify-center px-[22px] pt-2.5 pb-[max(7px,env(safe-area-inset-bottom))] min-[900px]:pb-[22px]"
      >
        <div className="flex w-full max-w-[370px] rounded-[40px] border border-[var(--openfuse-pill-border)] bg-[var(--openfuse-pill)] p-[5px] shadow-(--openfuse-pill-shadow)">
          {TABS.map((item) => {
            const active = item.id === tab;
            const className = cn(
              "flex h-[47px] flex-1 items-center justify-center rounded-[28px] text-foreground outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
              active
                ? "bg-[var(--openfuse-selected)]"
                : "hover:bg-[var(--openfuse-hover)]",
            );
            const icon = <item.icon className="size-[23px]" stroke={1.8} />;
            if (item.id === "chat") {
              // The centre Bot's main chat, the server's one, as the new design opens it everywhere.
              return bot ? (
                <button
                  aria-current={active ? "page" : undefined}
                  aria-label={item.label}
                  className={className}
                  disabled={mainChat.pending}
                  key={item.id}
                  onClick={() => openChat(mainChat, bot.id)}
                  type="button"
                >
                  {icon}
                </button>
              ) : (
                <Link
                  aria-current={active ? "page" : undefined}
                  aria-label={item.label}
                  className={className}
                  key={item.id}
                  to="/"
                >
                  {icon}
                </Link>
              );
            }
            return (
              <TabLink
                active={active}
                className={className}
                key={item.id}
                label={item.label}
                tab={item.id}
              >
                {icon}
              </TabLink>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

/**
 * Open a Bot's main chat. A refusal is not lost: `ChatFailure` draws the hook's error beside the
 * control that asked, so the promise's own rejection needs no second handler.
 */
function openChat(mainChat: ReturnType<typeof useOpenMainChat>, botId: string) {
  mainChat.open(botId).catch(() => undefined);
}

function ChatFailure({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p
      className="px-[22px] pt-2 text-center text-[11px] text-destructive"
      role="alert"
    >
      {loadFailureText(error, "Couldn't open your chat with this Bot.")}
    </p>
  );
}

/** Activity, Ideas and Routines are this skin's own screens; Connectors is OpenBot's Connections. */
function TabLink({
  tab,
  label,
  active,
  className,
  children,
}: {
  tab: Exclude<FuseTab, "chat">;
  label: string;
  active: boolean;
  className: string;
  children: ReactNode;
}) {
  const shared = {
    "aria-current": active ? ("page" as const) : undefined,
    "aria-label": label,
    className,
  };
  return tab === "apps" ? (
    <Link {...shared} to="/connections">
      {children}
    </Link>
  ) : (
    <Link {...shared} params={{ screen: tab }} to="/s/$screen">
      {children}
    </Link>
  );
}
