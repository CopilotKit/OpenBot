import {
  DOESNT_UPDATE_ITSELF,
  saysInstallFailure,
  type UpdateReadiness,
  updateOffered,
  updateUnderWay,
} from "@openbot/shared/desktop-updates";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as React from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { describe } from "@/components/layout/update-banner";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  checkAppUpdateMutationOptions,
  goBackToEarlierOpenBotMutationOptions,
  installAppUpdateMutationOptions,
  intelligenceMutationOptions,
  moveEarlierOpenBotMutationOptions,
  openLogFolderMutationOptions,
  restartOpenBotMutationOptions,
  stopOpenBotMutationOptions,
} from "@/lib/desktop/mutations";
import { type PartGroup, partLabel } from "@/lib/desktop/part-names";
import {
  type DesktopAppUpdateCheck,
  type DesktopPart,
  type DesktopStatus,
  desktopAppUpdateQueryOptions,
  desktopStatusQueryOptions,
  diagnostics,
  type EarlierOpenBot,
  earlierOpenBotQueryOptions,
  formatBytes,
  type IntelligenceReadiness,
  intelligenceReadinessQueryOptions,
  totalMemory,
} from "@/lib/desktop/queries";
import { loadFailure } from "@/lib/load-failure";
import { COMPUTER_SECTION } from "@/lib/settings/computer-sections";
import { queryClient } from "@/query-client";

const READINESS: Record<IntelligenceReadiness, string> = {
  ready: "Ready",
  starting: "Starting",
  stopped: "Stopped",
  degraded: "Not fully working",
  unknown: "Running",
};

/**
 * What OpenBot runs on this computer, what each part costs in memory, and Restart and Stop for each:
 * the This computer part of Settings -> Computer.
 *
 * In the words the desktop app's Status window uses for the same parts: the local Intelligence is
 * "OpenBot's services", and Docker or Podman is "Software OpenBot runs on". Their technical names,
 * the stack id and the build are in Copy diagnostics, for support.
 *
 * Only inside OpenBot Desktop: the desktop app is what can see and control the containers, Docker and
 * the local back end. In a browser there is nothing here to read, and the page leaves it out.
 */
export function ThisComputerSections() {
  // The quick read draws the page at once; the measured one fills the memory figures in after.
  const listed = useQuery(desktopStatusQueryOptions({ memory: false }));
  const measured = useQuery(desktopStatusQueryOptions({ memory: true }));
  const data = measured.data ?? listed.data;
  const readiness = useQuery({
    ...intelligenceReadinessQueryOptions(),
    enabled: Boolean(data?.intelligenceStack),
  });

  if (!data && (listed.isPending || measured.isPending)) return null;
  if (!data)
    return (
      <p className="text-destructive text-sm" role="alert">
        Couldn't read what OpenBot runs on this computer. Try again in a moment.
      </p>
    );
  const isMeasured = measured.data !== undefined;
  return (
    <>
      <OpenBotSection measured={isMeasured} status={data} />
      {data.intelligenceStack && (
        <IntelligenceSection
          measured={isMeasured}
          readiness={readiness.data}
          status={data}
        />
      )}
      <MachineSection readiness={readiness.data} status={data} />
    </>
  );
}

function OpenBotSection({
  measured,
  status,
}: {
  /** Container memory has been read; before that a total would count the processes alone. */
  measured: boolean;
  status: DesktopStatus;
}) {
  const restart = useMutation(restartOpenBotMutationOptions(queryClient));
  const stop = useMutation(stopOpenBotMutationOptions());
  const memory = totalMemory([...status.processes, ...status.containers]);
  const busy = restart.isPending || stop.isPending;
  return (
    <PageSection id={COMPUTER_SECTION.thisComputer} title="App">
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>
              {status.openbotRunning ? "Running" : "Stopped"}
            </ItemTitle>
            <ItemDescription>
              {restart.isPending
                ? "Restarting…"
                : stop.isPending
                  ? "Stopping…"
                  : [
                      // Nothing until the containers are measured: a total of the processes alone
                      // would be a smaller number that then jumps.
                      !status.openbotRunning
                        ? "Not using memory while stopped."
                        : !measured
                          ? null
                          : memory !== null
                            ? `${formatBytes(memory)} in use`
                            : // Self-Contained on a Mac sends its own processes, measured
                              // (`desktop_status::own_processes`); on Windows it sends none yet.
                              status.native
                              ? null
                              : "Couldn't measure memory use.",
                      // Restart is the desktop app's supervisor bringing its own processes back.
                      !status.native &&
                      status.openbotRunning &&
                      !status.openbotHeld
                        ? "Started before OpenBot Desktop last opened. Stop it, then start it again to restart."
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" ")}
            </ItemDescription>
          </ItemContent>
          {status.openbotRunning && (
            <ItemActions>
              {status.openbotHeld && (
                <Button
                  disabled={busy}
                  onClick={() => restart.mutate()}
                  size="sm"
                  variant="outline"
                >
                  Restart
                </Button>
              )}
              <Button
                disabled={busy}
                onClick={() => stop.mutate()}
                size="sm"
                variant="outline"
              >
                Stop
              </Button>
            </ItemActions>
          )}
        </Item>
        <PartRows group="bots" parts={status.processes} separatorFirst />
        <PartRows group="bots" parts={status.containers} separatorFirst />
        {status.native && <EarlierOpenBotRow running={status.openbotRunning} />}
      </PageRows>
    </PageSection>
  );
}

/** What each state of the earlier OpenBot says. */
const EARLIER_SAID = {
  offered:
    "Your earlier OpenBot is still on this computer. Move what you made there into this one.",
  moving: "Moving your earlier OpenBot here…",
  done: "Your earlier OpenBot moved here, and was removed from this computer.",
} as const;

/**
 * What the row says of an earlier OpenBot kept here: the sentence that kept it, or, once an update
 * offers the move again, what this version still can't move.
 */
function keptSaid(found: Extract<EarlierOpenBot, { state: "kept" }>): string {
  if (!found.again) return found.said;
  const holding = found.holding ?? [];
  if (holding.length === 0)
    return "This version of OpenBot can move everything that kept your earlier OpenBot on this computer. Move it again to finish.";
  return `This version of OpenBot can move more of your earlier OpenBot. Still kept on this computer for: ${holding.join(", ")}.`;
}

/**
 * Going back to an earlier OpenBot the move kept, as the desktop app's own screens say it
 * (`EARLIER_SAID` in desktop/src/Scv1Move.tsx). Only one of the two runs at a time.
 */
const GO_BACK_SAID = {
  stopped:
    "Your earlier OpenBot is stopped. Its routines and channels don't run while it's stopped. Nothing in it was changed or removed.",
  button: "Go back to your earlier OpenBot",
  asItWas: "This stops this OpenBot and starts your earlier one, as it was.",
  // Two spaces between the sentences.
  usedHere:
    "What you did here since the move stays here and doesn't go back with you.  You may have to sign in to some apps again.",
  starting: "Starting your earlier OpenBot…",
} as const;

/**
 * Whether this OpenBot was used since the move kept the earlier one. Until the desktop app says
 * (`usedHere`), a kept move counts as used: this OpenBot ran after it, so saying what stays here is
 * the safe side.
 */
function usedSinceMove(found: Extract<EarlierOpenBot, { state: "kept" }>) {
  return found.usedHere ?? true;
}

/**
 * The OpenBot installed before Self-Contained, and the move of it into this one: offered, under way,
 * kept on this computer with why, or done (`earlier_openbot` in desktop_page.rs). The desktop app's
 * Status window opens this page, so the move is offered here as well as there. Only in the
 * Self-Contained build, which is what moves an earlier OpenBot.
 */
function EarlierOpenBotRow({ running }: { running: boolean }) {
  const earlier = useQuery(earlierOpenBotQueryOptions());
  const move = useMutation(moveEarlierOpenBotMutationOptions(queryClient));
  const goBack = useMutation(
    goBackToEarlierOpenBotMutationOptions(queryClient),
  );
  const found = earlier.data;
  if (!found) return null;
  const said =
    found.state === "kept" ? keptSaid(found) : EARLIER_SAID[found.state];
  const offered =
    found.state === "offered" || (found.state === "kept" && found.again);
  return (
    <>
      <Separator />
      <Item size="sm">
        <ItemContent>
          <ItemTitle>Earlier OpenBot</ItemTitle>
          <ItemDescription>{said}</ItemDescription>
          {move.isError && (
            <ItemDescription className="text-destructive" role="alert">
              {reason(move.error)}
            </ItemDescription>
          )}
        </ItemContent>
        {offered && (
          <ItemActions>
            <Button
              disabled={!running || move.isPending || goBack.isPending}
              onClick={() => move.mutate()}
              size="sm"
              variant="outline"
            >
              Move your earlier OpenBot here
            </Button>
          </ItemActions>
        )}
      </Item>
      {/* Kept by the move: stopped, and the person can go back to it. Never both at once. */}
      {found.state === "kept" && (
        <Item size="sm">
          <ItemContent>
            <ItemDescription>{GO_BACK_SAID.stopped}</ItemDescription>
            <ItemDescription>
              {goBack.isPending
                ? GO_BACK_SAID.starting
                : usedSinceMove(found)
                  ? GO_BACK_SAID.usedHere
                  : GO_BACK_SAID.asItWas}
            </ItemDescription>
            {goBack.isError && (
              <ItemDescription className="text-destructive" role="alert">
                {reason(goBack.error)}
              </ItemDescription>
            )}
          </ItemContent>
          <ItemActions>
            <Button
              disabled={goBack.isPending || move.isPending}
              onClick={() => goBack.mutate()}
              size="sm"
              variant="outline"
            >
              {GO_BACK_SAID.button}
            </Button>
          </ItemActions>
        </Item>
      )}
    </>
  );
}

function IntelligenceSection({
  measured,
  readiness,
  status,
}: {
  /** Container memory has been read. */
  measured: boolean;
  readiness: IntelligenceReadiness | undefined;
  status: DesktopStatus;
}) {
  const intelligence = useMutation(intelligenceMutationOptions(queryClient));
  const running =
    status.intelligenceContainers.length > 0 && readiness !== "stopped";
  const memory = totalMemory(status.intelligenceContainers);
  return (
    <PageSection
      description="These keep your Bots' conversations and skills. OpenBot needs them while it runs."
      title="OpenBot's services"
    >
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>
              {running ? READINESS[readiness ?? "unknown"] : "Stopped"}
            </ItemTitle>
            <ItemDescription>
              {intelligence.isPending
                ? intelligence.variables === "start"
                  ? "Starting…"
                  : "Stopping…"
                : intelligence.error
                  ? intelligence.error.message
                  : !running
                    ? "Not using memory while stopped."
                    : !measured
                      ? null
                      : memory !== null
                        ? `${formatBytes(memory)} in use`
                        : "Couldn't measure memory use."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            {running ? (
              <>
                <Button
                  disabled={intelligence.isPending}
                  onClick={async () => {
                    await intelligence.mutateAsync("stop");
                    intelligence.mutate("start");
                  }}
                  size="sm"
                  variant="outline"
                >
                  Restart
                </Button>
                <Button
                  disabled={intelligence.isPending}
                  onClick={() => intelligence.mutate("stop")}
                  size="sm"
                  variant="outline"
                >
                  Stop
                </Button>
              </>
            ) : (
              <Button
                disabled={intelligence.isPending}
                onClick={() => intelligence.mutate("start")}
                size="sm"
                variant="outline"
              >
                Start
              </Button>
            )}
          </ItemActions>
        </Item>
        <PartRows
          group="back-end"
          parts={status.intelligenceContainers}
          separatorFirst
        />
      </PageRows>
    </PageSection>
  );
}

function MachineSection({
  readiness,
  status,
}: {
  readiness: IntelligenceReadiness | undefined;
  status: DesktopStatus;
}) {
  const [copied, setCopied] = React.useState(false);
  return (
    <PageSection
      action={
        <Button
          onClick={async () => {
            await navigator.clipboard.writeText(diagnostics(status, readiness));
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          }}
          size="sm"
          variant="outline"
        >
          {copied ? "Copied" : "Copy diagnostics"}
        </Button>
      }
      title="Details"
    >
      <PageRows>
        {/* Docker or Podman, said as setup says it. Which one is in Copy diagnostics. Self-Contained
            runs on neither, as the Status window shows it. */}
        {!status.native && (
          <>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Software OpenBot runs on</ItemTitle>
                {!status.engine && (
                  <ItemDescription className="line-clamp-none">
                    OpenBot needs this to run. If you use Docker Desktop, open
                    it and wait for it to start.
                  </ItemDescription>
                )}
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm">
                  {status.engine ? "Running" : "Not running"}
                </span>
              </ItemActions>
            </Item>
            <Separator />
          </>
        )}
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Installed in</ItemTitle>
            <ItemDescription className="line-clamp-none break-all">
              {status.root}
            </ItemDescription>
          </ItemContent>
        </Item>
        {status.logFolder && (
          <>
            <Separator />
            <LogsRow folder={status.logFolder} />
          </>
        )}
        <Separator />
        <VersionRow status={status} />
      </PageRows>
    </PageSection>
  );
}

/**
 * Where the desktop app keeps its log, with Open log folder, so a person can share the file when
 * they ask for help. The desktop app opens its own folder; nothing here names a path to open.
 */
export function LogsRow({ folder }: { folder: string }) {
  const open = useMutation(openLogFolderMutationOptions());
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>Logs</ItemTitle>
        <ItemDescription className="line-clamp-none">
          Logs stay on this computer and leave out your keys and messages. Share
          them when you ask for help.
        </ItemDescription>
        <ItemDescription className="line-clamp-none break-all">
          {folder}
        </ItemDescription>
        {open.error && (
          <ItemDescription
            className="line-clamp-none text-destructive"
            role="alert"
          >
            {loadFailure(
              open.error,
              "Couldn't open the log folder. Find it at the path above.",
            )}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Button
          disabled={open.isPending}
          onClick={() => open.mutate()}
          size="sm"
          variant="outline"
        >
          Open log folder
        </Button>
      </ItemActions>
    </Item>
  );
}

/**
 * The desktop app's version, with Check for updates. The same check as Check for Updates… in the
 * tray: the app reads its update feed at once and says what it found. On Windows, which has no menu
 * bar, this and the tray are the places to ask.
 *
 * A build that never updates itself (internal, candidate, or without the updater) says so up front
 * in the setup window's words, with no button: the tray and the menus don't offer the check either.
 *
 * A newer version found says how ready it is, as the banner does: downloading in the background
 * while this version keeps running, then ready to install in a few minutes.
 */
export function VersionRow({ status }: { status: DesktopStatus }) {
  const check = useMutation(checkAppUpdateMutationOptions(queryClient));
  const install = useMutation(installAppUpdateMutationOptions(queryClient));
  // The download's progress, asked twice a second from the click on, as the banner asks once it
  // sees an install under way; and every five seconds while the new version downloads in the
  // background, so its share moves.
  const offer = useQuery({
    ...desktopAppUpdateQueryOptions(),
    refetchInterval: (query) =>
      install.isPending
        ? 500
        : query.state.data?.ready?.state === "preparing"
          ? 5_000
          : false,
  });
  const progress = offer.data?.installing ?? null;
  const movesFirst = offer.data?.movesFirst;
  const installing = updateUnderWay(install.isPending, progress, movesFirst);
  const found = check.data;
  // An older desktop app doesn't say, and its check answers for itself. No button until the first
  // answer, so a build that doesn't update itself never shows one for a moment.
  const updatesItself = offer.data?.updatesItself !== false;
  return (
    <Item size="sm">
      <ItemContent>
        {/* The build it was made from is for support, in Copy diagnostics. */}
        <ItemTitle>Version {status.version}</ItemTitle>
        {!updatesItself && (
          <ItemDescription className="line-clamp-none text-foreground">
            {DOESNT_UPDATE_ITSELF}
          </ItemDescription>
        )}
        {found && !check.isPending && (
          <ItemDescription
            className="line-clamp-none text-foreground"
            role="status"
          >
            {checked(found, offer.data?.ready)}
          </ItemDescription>
        )}
        {check.error && (
          <ItemDescription
            className="line-clamp-none text-destructive"
            role="alert"
          >
            {reason(check.error)}
          </ItemDescription>
        )}
        {install.error && !installing && saysInstallFailure(movesFirst) && (
          <ItemDescription
            className="line-clamp-none text-destructive"
            role="alert"
          >
            Couldn't install the update: {reason(install.error)}
          </ItemDescription>
        )}
      </ItemContent>
      {updatesItself && !offer.isLoading && (
        <ItemActions>
          {found?.found === "available" ? (
            <Button
              disabled={installing}
              onClick={() => install.mutate()}
              size="sm"
            >
              {installing ? describe(progress) : "Update and restart"}
            </Button>
          ) : (
            <Button
              disabled={check.isPending}
              onClick={() => check.mutate()}
              size="sm"
              variant="outline"
            >
              {check.isPending ? "Checking…" : "Check for updates"}
            </Button>
          )}
        </ItemActions>
      )}
    </Item>
  );
}

/**
 * What a check found, in a sentence. A newer version says how ready it is now (`ready`, from the
 * app's offer, which moves on after the check), or as the check found it.
 */
function checked(
  found: DesktopAppUpdateCheck,
  ready?: UpdateReadiness | null,
): string {
  switch (found.found) {
    case "available":
      return updateOffered(found.version, ready ?? found.ready);
    case "upToDate":
      return `OpenBot ${found.current} is up to date.`;
    case "installing":
      return `OpenBot is downloading ${found.version} and restarts when it's done.`;
    case "notOffered":
      return DOESNT_UPDATE_ITSELF;
  }
}

/** The desktop app refuses with its own sentence, as a plain string. */
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Each container or process as a read-only row: what it is for, and its memory as the value. */
function PartRows({
  parts,
  group,
  separatorFirst = false,
}: {
  parts: DesktopPart[];
  group: PartGroup;
  separatorFirst?: boolean;
}) {
  return parts.map((part, index) => (
    <React.Fragment key={part.name}>
      {(separatorFirst || index > 0) && <Separator />}
      <Item size="sm">
        <ItemContent>
          <ItemTitle className="font-normal">
            {partLabel(part.name, group)}
          </ItemTitle>
        </ItemContent>
        <ItemActions>
          <span className="text-muted-foreground text-sm tabular-nums">
            {part.memoryBytes === null
              ? "Not measured"
              : formatBytes(part.memoryBytes)}
          </span>
        </ItemActions>
      </Item>
    </React.Fragment>
  ));
}
