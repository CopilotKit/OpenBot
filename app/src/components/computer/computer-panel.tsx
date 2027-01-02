import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  IconDeviceDesktop,
  IconDeviceDesktopOff,
  IconLock,
  IconPlayerPlay,
  IconTerminal2,
} from "@/components/icons";
import { PageEmpty } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import { statusInk } from "@/components/ui/status-tint";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  asleepOrStarting,
  WindowsComputerAsleep,
} from "@/components/windows-computer/windows-computer-asleep";
import { WindowsComputerView } from "@/components/windows-computer/windows-computer-page";
import { agentQueryOptions } from "@/lib/agents/queries";
import {
  COMPUTER_REFUSED_SAID,
  COMPUTER_REFUSED_TITLE,
  computerRefusedFor,
} from "@/lib/computers/access";
import {
  followedView,
  onComputerViewRequest,
  type PanelView,
  subscribeToViews,
  takeRequestedView,
} from "@/lib/computers/panel-view";
import { computerStatusQueryOptions } from "@/lib/computers/queries";
import { useComputerControl } from "@/lib/computers/use-control";
import {
  useNoBotComputers,
  useOffersWindowsComputers,
  useRedesign,
} from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import { windowsComputerQueryOptions } from "@/lib/windows-computer/queries";
import { ActivityLog } from "./activity-log";
import { ComputerPaused } from "./computer-starting";
import { ComputerTerminal } from "./computer-terminal";
import { ComputerView } from "./computer-view";
import { ComputerPanelControl } from "./panel-control";

/**
 * The current live computer, separate from screenshots kept in historical tool results.
 *
 * Two views of the one computer: its screen, and its terminal (the Bot's live shell).
 *
 * WHICH ONE IS IN FRONT. The one the Bot last worked in: a command puts the terminal in front, a page
 * the screen, and a Bot that has only used its shell opens on the terminal (panel-view.ts). Once the
 * person picks a tab, or clicks a command in the chat to see it here, their choice holds until the
 * panel closes; opened again, it follows the Bot again.
 *
 * The Terminal tab mounts only while it is open, so a closed one holds no socket; the screen stays
 * mounted, and stops polling on its own while it cannot be seen.
 */
export function ComputerViewPanel({
  agentId,
  name,
}: {
  agentId: string;
  name?: string;
}) {
  /*
   * AN OPENBOT WITH NO COMPUTERS FOR BOTS SAYS SO, AND ASKS NOTHING. The server refuses every call
   * about a computer there. The screen read those refusals as a computer on its way up, so the panel
   * said "Starting the Bot's computer" for two and a half minutes and then "Can't show the screen
   * right now", over a wheel that reported it could not be checked. Nothing in the live panel is
   * drawn in that state, so nothing in it reads a status, the wheel or a screenshot.
   *
   * Until the deployment has said which it is, nothing is drawn: the first read of the wheel is
   * refused at once where there are no computers, and would be on screen as a failure.
   */
  const bot = useQuery(agentQueryOptions(agentId));
  const noComputers = useNoBotComputers();
  // A Bot set to work on a Windows computer (Bot.computer) shows that one: one computer at a time.
  if (bot.data?.computer === "windows") return <WindowsComputerPanel />;
  if (bot.isPending) return null;
  if (noComputers === undefined) return null;
  if (noComputers)
    return (
      // The empty state brings its own 16px above it, which is the panel's top padding.
      <section aria-label="Computer sidebar" className="px-4 pb-4">
        <PageEmpty icon={IconDeviceDesktopOff} title="No computers for Bots">
          Bots can't browse or run commands on this OpenBot. An admin can set
          computers up.
        </PageEmpty>
      </section>
    );
  /*
   * A BOT WHOSE COMPUTER THIS PERSON MAY NOT SEE SAYS SO, AND OPENS NOTHING. A teammate on a private Bot shared with
   * them: the server answers every call about its computer 404 (lib/computers/access.ts). The panel used to read
   * those as a computer still starting, a wheel still being checked and a terminal reconnecting, for ever. Nothing
   * of the live panel is drawn here, so no screenshot, status, wheel or activity is read and no socket is opened.
   */
  if (computerRefusedFor(bot.data)) return <RefusedComputerPanel />;
  return <LiveComputerPanel agentId={agentId} name={name} />;
}

/** The panel where this person may not see the Bot's computer. */
function RefusedComputerPanel() {
  return (
    // The empty state brings its own 16px above it, which is the panel's top padding.
    <section aria-label="Computer sidebar" className="px-4 pb-4">
      <PageEmpty icon={IconLock} title={COMPUTER_REFUSED_TITLE}>
        {COMPUTER_REFUSED_SAID}
      </PageEmpty>
    </section>
  );
}

/**
 * The panel for a Bot that works on a Windows computer: the person's own, whichever of their Bots it is (a person
 * has one in each organization). Its live screen, who is using it, and its recording; nothing of the browser computer
 * is drawn: that Bot has none.
 */
function WindowsComputerPanel() {
  // Where the deployment says there are no Windows computers, nothing asks: that read is a 404, drawn as none below.
  const offered = useOffersWindowsComputers();
  const computer = useQuery({
    ...windowsComputerQueryOptions(),
    enabled: offered === true,
  });
  if (offered === undefined || (offered && computer.isPending)) return null;
  return (
    <section aria-label="Windows computer sidebar" className="px-4 pb-4">
      {computer.error ? (
        <p className="pt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            computer.error,
            "Couldn't load your Windows computer. Try again in a moment.",
          )}
        </p>
      ) : !computer.data ? (
        <PageEmpty icon={IconDeviceDesktopOff} title="No Windows computers">
          Windows computers aren't on for this OpenBot.
        </PageEmpty>
      ) : asleepOrStarting(computer.data) ? (
        <WindowsComputerAsleep computer={computer.data} />
      ) : !computer.data.enrolled ? (
        <PageEmpty icon={IconDeviceDesktopOff} title="No Windows computer yet">
          This Bot works on your Windows computer, and you haven't connected
          one.{" "}
          <Link className="underline underline-offset-4" to="/windows-computer">
            Connect your Windows computer
          </Link>
        </PageEmpty>
      ) : (
        <WindowsComputerView compact computer={computer.data} />
      )}
    </section>
  );
}

/** The panel where there are computers for Bots: this Bot's screen, its terminal and what it did. */
function LiveComputerPanel({
  agentId,
  name,
}: {
  agentId: string;
  name?: string;
}) {
  const following = useSyncExternalStore(
    subscribeToViews,
    () => followedView(agentId),
    () => followedView(agentId),
  );
  /** The person's own choice, for this Bot, until the panel closes. */
  const [picked, setPicked] = useState<{
    agentId: string;
    view: PanelView;
  } | null>(() => {
    const asked = takeRequestedView(agentId);
    return asked ? { agentId, view: asked } : null;
  });
  // Asked for while the panel is open: a command in the chat clicked.
  useEffect(
    () =>
      onComputerViewRequest((request) => {
        if (request.computerId !== agentId) return;
        takeRequestedView(agentId);
        setPicked({ agentId, view: request.view });
      }),
    [agentId],
  );
  const view =
    (picked?.agentId === agentId ? picked.view : undefined) ??
    following ??
    "screen";

  // One wheel for the whole computer: whoever holds it holds the screen and the terminal both.
  const { control, someoneElse, refused } = useComputerControl(agentId);
  const redesign = useRedesign();
  // Read as the screen reads it, never waking the computer: the same status every place names its state from.
  const paused =
    useQuery({ ...computerStatusQueryOptions(agentId), enabled: redesign }).data
      ?.paused === true;
  const youHaveIt =
    control?.holder === "human" && !control.transitioning && !someoneElse;

  /*
   * A server older than `Bot.computerAccess` says it only by refusing: the wheel's first read answers 404, and the
   * panel then says what it says above, closing the screen and the terminal with their reads and sockets.
   */
  if (refused) return <RefusedComputerPanel />;

  /*
   * THE NEW DESIGN'S PANEL. Screen and Terminal, with Follow Bot once the person has picked a view; the screen alone,
   * and under it one block saying who has the wheel with what can be pressed (`ComputerPanelControl`); then Activity.
   * The panel's head (the side panel's) carries its settings, Expand and Close.
   */
  if (redesign)
    return (
      <section aria-label="Computer sidebar" className="computer-panel">
        <Tabs
          onValueChange={(next) =>
            setPicked({ agentId, view: next as PanelView })
          }
          value={view}
        >
          <div className="computer-tabs">
            <TabsList aria-label="Computer view">
              <TabsTrigger value="screen">
                <IconDeviceDesktop data-icon="inline-start" />
                Screen
              </TabsTrigger>
              <TabsTrigger value="terminal">
                <IconTerminal2 data-icon="inline-start" />
                Terminal
              </TabsTrigger>
            </TabsList>
            {picked?.agentId === agentId && !youHaveIt ? (
              <Button
                className="computer-follow"
                onClick={() => setPicked(null)}
                size="sm"
                variant="ghost"
              >
                <IconPlayerPlay data-icon="inline-start" />
                Follow Bot
              </Button>
            ) : null}
          </div>
          <TabsContent keepMounted value="screen">
            {/* Paused by the person: said in place of the screen, with Resume computer, as the design has it. */}
            {paused ? (
              <div className="computer-tile @container relative h-[clamp(16rem,55vh,30rem)] bg-muted">
                <ComputerPaused
                  botId={agentId}
                  className="absolute inset-0"
                  owner={name ? `${name}'s` : "the Bot's"}
                />
              </div>
            ) : (
              <ComputerView
                active
                bare
                computerId={agentId}
                name={name}
                minWidth={0}
                opensToDrive
              />
            )}
          </TabsContent>
          <TabsContent value="terminal">
            <ComputerTerminal bare computerId={agentId} name={name} />
          </TabsContent>
        </Tabs>
        <ComputerPanelControl botId={agentId} name={name} />
        <div className="computer-activity">
          <h3>Activity</h3>
          <ActivityLog computerId={agentId} />
        </div>
      </section>
    );

  return (
    <section aria-label="Computer sidebar" className="p-4">
      <Tabs
        onValueChange={(next) =>
          setPicked({ agentId, view: next as PanelView })
        }
        value={view}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="Computer view">
            <TabsTrigger value="screen">
              <IconDeviceDesktop data-icon="inline-start" />
              Screen
            </TabsTrigger>
            <TabsTrigger value="terminal">
              <IconTerminal2 data-icon="inline-start" />
              Terminal
            </TabsTrigger>
          </TabsList>
          {youHaveIt ? (
            <span
              className={`rounded-full px-2.5 py-1 font-medium text-xs ${statusInk.warning}`}
              role="status"
            >
              You have control
            </span>
          ) : null}
        </div>
        <TabsContent keepMounted value="screen">
          <ComputerView
            active
            computerId={agentId}
            name={name}
            minWidth={0}
            opensToDrive
          />
        </TabsContent>
        <TabsContent value="terminal">
          <ComputerTerminal computerId={agentId} name={name} />
        </TabsContent>
      </Tabs>
      <div className="mt-8">
        <h2 className="mb-2 font-medium text-sm">Activity</h2>
        <ActivityLog computerId={agentId} />
      </div>
    </section>
  );
}
