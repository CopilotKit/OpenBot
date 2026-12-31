import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import { formatTime } from "@openbot/shared/time-text";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  IconChevronRight,
  IconDeviceDesktop,
  IconDeviceDesktopOff,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useBotNames } from "@/lib/agents/bot-names";
import { useBotListScope } from "@/lib/agents/list-scope";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { clearBrowserMutationOptions } from "@/lib/browser/mutations";
import { setComputerStateMutationOptions } from "@/lib/computers/mutations";
import {
  type ComputerIsolation,
  type ComputerProfile,
  computerFleetPagesQueryOptions,
} from "@/lib/computers/queries";
import { FailureNotice } from "@/lib/load-failure";
import { type ComputerChange, useManagePaths } from "@/lib/manage-paths";

export type { ComputerChange };

/** What a computer's page can ask to do, each confirmed on a page of its own first. */
export const COMPUTER_CHANGES = [
  "stop",
  "clear",
  "reset",
  "update",
] as const satisfies readonly ComputerChange[];

export function isComputerChange(value: unknown): value is ComputerChange {
  return (
    typeof value === "string" &&
    (COMPUTER_CHANGES as readonly string[]).includes(value)
  );
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The change a confirm page just made, said once on the computer's page it returns to. */
    computerChanged?: ComputerChange;
  }
}

/**
 * A person's own OpenBot browser, the one Teach a Bot records in. It is listed beside the Bots'
 * browsers, under an id that is no Bot's.
 */
export function isOwnBrowser(computer: ComputerProfile): boolean {
  return computer.botId !== undefined && isPersonBrowserId(computer.botId);
}

/** Who a computer is for, as a row names them. */
function personOf(computer: ComputerProfile): string | undefined {
  return computer.person?.name ?? computer.person?.email ?? computer.personId;
}

/**
 * How Admin's computer list names a computer, in the words the rest of Admin uses, for the list
 * and the page each row opens.
 *
 * A person's computer is named for the person. An isolated Bot's is named for the Bot. On a shared
 * computer a row is one person's seat on one Bot, so it names both.
 */
export function useComputerWords(isolation: ComputerIsolation | null) {
  const nameFor = useBotNames();
  // Where the row already names the person: "Sam Lee · General Assistant".
  const ownNameFor = useBotNames({ whose: false });

  const titleOf = (computer: ComputerProfile): string => {
    if (isOwnBrowser(computer)) {
      const owner = computer.person?.name ?? computer.person?.email;
      return owner
        ? `${owner}'s OpenBot browser`
        : "A person's OpenBot browser";
    }
    const person = personOf(computer);
    if (computer.kind === "person") {
      return computer.botId
        ? `${person} · ${ownNameFor(computer.botId)}`
        : `${person}'s computer`;
    }
    return computer.botId ? nameFor(computer.botId) : computer.computer;
  };

  /** What a computer carries, said once before its state. */
  const scopeOf = (computer: ComputerProfile): string => {
    if (isOwnBrowser(computer)) return "Their own browser for Teach a Bot";
    if (computer.kind === "person") {
      return computer.botId
        ? "This person's profile and folder for this Bot"
        : "Runs every Bot this person uses";
    }
    return isolation === "shared"
      ? "This Bot's profile from before each person had their own"
      : "Isolated: a computer of its own, shared by everyone who uses it";
  };

  /** Whether its browser runs, and that it is behind the current image. */
  const stateOf = (computer: ComputerProfile): string => {
    const running = computer.running
      ? `Browser running since ${formatTime(computer.startedAt ?? "")}`
      : "No browser running";
    return computer.updateAvailable
      ? `${running} · Update available`
      : running;
  };

  return { titleOf, scopeOf, stateOf };
}

/** The Bot's orb where a computer has a Bot, a computer's glyph where it is a person's. */
function ComputerMark({ computer }: { computer: ComputerProfile }) {
  const scope = useBotListScope();
  const bots = useQuery(agentListQueryOptions(false, scope)).data;
  const nameFor = useBotNames();
  if (computer.botId && !isOwnBrowser(computer)) {
    const bot = bots?.find((one) => one.id === computer.botId);
    return (
      <ItemMedia>
        <AbstractAvatar
          name={bot?.name ?? nameFor(computer.botId)}
          seed={bot?.avatarSeed ?? computer.botId}
          size={26}
        />
      </ItemMedia>
    );
  }
  return (
    <ItemMedia variant="icon">
      <IconDeviceDesktop />
    </ItemMedia>
  );
}

/**
 * One computer in Admin's list: its mark, its name, and its state, opening its own page. Every
 * change to a computer starts there, so the list carries no buttons.
 */
export function ComputerFleetRow({
  computer,
  isolation,
}: {
  computer: ComputerProfile;
  isolation: ComputerIsolation | null;
}) {
  const paths = useManagePaths();
  const words = useComputerWords(isolation);
  return (
    <Item render={<Link {...paths.computer(computer)} />} size="sm">
      <ComputerMark computer={computer} />
      <ItemContent>
        <ItemTitle title={computer.computer}>{words.titleOf(computer)}</ItemTitle>
        <ItemDescription>{words.stateOf(computer)}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * The one computer a page is about, found by the server's search on its id (`person:<id>` or
 * `bot:<id>`) and, on a shared computer, its Bot. Null once the list has said it isn't there.
 */
function useComputer(computer: string, bot: string | undefined) {
  const fleet = useInfiniteQuery(
    computerFleetPagesQueryOptions({
      search: computer,
      ...(bot ? { botId: bot } : {}),
    }),
  );
  const pages = fleet.data?.pages;
  const found = pages
    ? (pages
        .flatMap((page) => page.computers)
        .find(
          (one) =>
            one.computer === computer && (one.botId ?? undefined) === bot,
        ) ?? null)
    : undefined;
  return {
    fleet,
    found,
    isolation: pages?.[0]?.isolation ?? null,
  };
}

/** The row a computer's page and its confirm page start with: whose it is, and its state. */
function ComputerHeaderRow({
  computer,
  isolation,
}: {
  computer: ComputerProfile;
  isolation: ComputerIsolation | null;
}) {
  const words = useComputerWords(isolation);
  return (
    <PageRows>
      <Item size="sm">
        <ComputerMark computer={computer} />
        <ItemContent>
          <ItemTitle title={computer.computer}>
            {words.titleOf(computer)}
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            {`${words.scopeOf(computer)} · ${words.stateOf(computer)} · ${
              computer.egress === undefined
                ? "Egress not reported"
                : computer.egress === null
                  ? "Leaves directly"
                  : `Leaves through ${computer.egress}`
            }`}
          </ItemDescription>
        </ItemContent>
      </Item>
    </PageRows>
  );
}

/** The person's own browser is the only one Clear browser data reaches: the server clears no other. */
function useClearable(computer: ComputerProfile | null | undefined): boolean {
  const me = useQuery(currentUserQueryOptions()).data?.id;
  return Boolean(
    computer && isOwnBrowser(computer) && me && computer.personId === me,
  );
}

/** What a change does, as a row on the computer's page offers it. */
const OFFER: Record<ComputerChange, { title: string; description: string }> =
  {
    stop: {
      title: "Stop browser",
      description: "Close the open pages. Sign-ins are kept.",
    },
    clear: {
      title: "Clear browser data",
      description: "Sign out of sites in this browser.",
    },
    reset: {
      title: "Reset computer",
      description: "Start again with a fresh profile.",
    },
    // Its line names the deployment, so `ChangeRow` writes it.
    update: { title: "Update computer", description: "" },
  };

/** What was done, said once on the computer's page after its confirm page. */
const DONE: Record<ComputerChange, string> = {
  stop: "Browser stopped.",
  clear: "Browser data cleared.",
  reset: "Computer reset.",
  update: "Computer updated.",
};

function ChangeRow({
  change,
  computer,
}: {
  change: ComputerChange;
  computer: ComputerProfile;
}) {
  const paths = useManagePaths();
  return (
    <Item
      render={<Link {...paths.computerChange(computer, change)} />}
      size="sm"
    >
      <ItemContent>
        <ItemTitle>{OFFER[change].title}</ItemTitle>
        <ItemDescription>
          {change === "update"
            ? `Move it to the computer image ${paths.deploymentName} now runs.`
            : OFFER[change].description}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/** Rows split by dividers, none after the last. */
function Rows({ children }: { children: ReactNode[] }) {
  const shown = children.filter(Boolean);
  return (
    <PageRows>
      {shown.flatMap((child, index) =>
        index === 0 ? [child] : [<Separator key={`divider-${index}`} />, child],
      )}
    </PageRows>
  );
}

/**
 * One computer in Admin: whose it is and its state, then what can be done to it. Each change opens a
 * page that says what it does before it is made (`ComputerChangePage`).
 */
export function ComputerPage({
  computer: id,
  bot,
}: {
  computer: string;
  bot?: string;
}) {
  const paths = useManagePaths();
  const { fleet, found: computer, isolation } = useComputer(id, bot);
  const clearable = useClearable(computer);
  const changed = useLocation({
    select: (location) => location.state.computerChanged,
  });
  return (
    <PageShell
      backButton={{ label: "Computers", linkProps: paths.computers() }}
      title="Computer"
    >
      {/* Said once, politely, after a confirm page made the change and came back here. */}
      <p aria-live="polite" className="sr-only" role="status">
        {changed ? DONE[changed] : ""}
      </p>
      <FailureNotice
        error={fleet.error}
        own="Couldn't load the computer. Try again in a moment."
      />
      {computer === undefined ? null : computer === null ? (
        fleet.error ? null : (
          <PageEmpty
            icon={IconDeviceDesktopOff}
            title="This computer is no longer available."
          />
        )
      ) : (
        <>
          <ComputerHeaderRow computer={computer} isolation={isolation} />
          {computer.running || clearable ? (
            <PageSection title="Browser">
              <Rows>
                {[
                  computer.running ? (
                    <ChangeRow change="stop" computer={computer} key="stop" />
                  ) : null,
                  clearable ? (
                    <ChangeRow
                      change="clear"
                      computer={computer}
                      key="clear"
                    />
                  ) : null,
                ]}
              </Rows>
            </PageSection>
          ) : null}
          <PageSection>
            <Rows>
              {[
                <ChangeRow change="reset" computer={computer} key="reset" />,
                computer.updateAvailable ? (
                  <ChangeRow change="update" computer={computer} key="update" />
                ) : null,
              ]}
            </Rows>
          </PageSection>
          <p className="mt-4 text-muted-foreground text-sm">
            Each change shows in{" "}
            <Link className="underline" {...paths.audit()}>
              {paths.auditLabel}
            </Link>
            .
          </p>
        </>
      )}
    </PageShell>
  );
}

/**
 * What a change really does to this computer, as the server makes it. Never softened: a reset
 * deletes the profile and signs it out of everything, and can't be undone.
 */
function consequenceOf(
  change: ComputerChange,
  computer: ComputerProfile,
  deploymentName: string,
): string {
  switch (change) {
    case "stop":
      return "Closes the computer's browsers and keeps their sign-ins. It starts again the next time a Bot needs it.";
    case "clear":
      return "Cookies, saved passwords and history are wiped. You'll have to sign in everywhere again.";
    case "update":
      return `It moves to the computer image ${deploymentName} now runs. Its files and sign-ins are kept. If it's running, it restarts and stops what it's doing.`;
    case "reset":
      return `${
        computer.kind === "person" && !computer.botId
          ? "Every Bot's profile on this person's computer is deleted. Each is signed out of every service and starts clean."
          : isOwnBrowser(computer)
            ? "Its profile is deleted. The person is signed out of every site they signed in to in it."
            : "Its profile is deleted. The Bot is signed out of every service and starts clean."
      } You can't undo this.`;
  }
}

const VERB: Record<ComputerChange, { label: string; pending: string }> = {
  stop: { label: "Stop browser", pending: "Stopping…" },
  clear: { label: "Clear browser data", pending: "Clearing…" },
  reset: { label: "Reset computer", pending: "Resetting…" },
  update: { label: "Update computer", pending: "Updating…" },
};

/**
 * The page a computer's change is confirmed on: the computer, what the change really does, then
 * Cancel and the change. Made, it goes back to the computer's page and says so there; refused, it
 * says why beside the buttons.
 */
export function ComputerChangePage({
  computer: id,
  bot,
  change,
}: {
  computer: string;
  bot?: string;
  change: ComputerChange;
}) {
  const paths = useManagePaths();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { fleet, found: computer, isolation } = useComputer(id, bot);
  const clearable = useClearable(computer);
  const setState = useMutation(setComputerStateMutationOptions(queryClient));
  const clear = useMutation(clearBrowserMutationOptions(queryClient));
  const pending = setState.isPending || clear.isPending;
  const error = change === "clear" ? clear.error : setState.error;
  const back = paths.computer({ computer: id, ...(bot ? { botId: bot } : {}) });

  // Offered only where the computer's page offers it: Clear on the person's own browser, Stop while it runs.
  const offered =
    computer &&
    (change === "clear"
      ? clearable
      : change === "update"
        ? computer.updateAvailable === true
        : change === "stop"
          ? computer.running
          : true);

  const done = () =>
    navigate({ ...back, replace: true, state: { computerChanged: change } });
  const make = () => {
    if (!computer) return;
    if (change === "clear") {
      clear.mutate(undefined, { onSuccess: done });
      return;
    }
    setState.mutate(
      {
        action: change,
        computer: computer.computer,
        ...(computer.botId ? { botId: computer.botId } : {}),
      },
      { onSuccess: done },
    );
  };

  return (
    <PageShell
      backButton={{ label: "Computer", linkProps: back }}
      title="Review change"
    >
      <FailureNotice
        error={fleet.error}
        own="Couldn't load the computer. Try again in a moment."
      />
      {computer === undefined ? null : computer === null || !offered ? (
        fleet.error ? null : (
          <PageEmpty
            icon={IconDeviceDesktopOff}
            title="This computer is no longer available."
          />
        )
      ) : (
        <>
          <ComputerHeaderRow computer={computer} isolation={isolation} />
          <p className="mt-4 max-w-prose text-muted-foreground text-sm">
            {consequenceOf(change, computer, paths.deploymentName)}
          </p>
          <FailureNotice className="mt-4" error={error} />
          <div className="mt-4 flex justify-end gap-3">
            <Button
              render={(props) => <Link {...props} {...back} />}
              size="sm"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              disabled={pending}
              onClick={make}
              size="sm"
              variant={
                change === "reset" || change === "clear"
                  ? "destructive"
                  : "default"
              }
            >
              {pending ? VERB[change].pending : VERB[change].label}
            </Button>
          </div>
        </>
      )}
    </PageShell>
  );
}
