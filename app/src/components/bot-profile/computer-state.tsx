import { useQuery } from "@tanstack/react-query";
import { IconDeviceDesktop } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { computerStatusQueryOptions } from "@/lib/computers/queries";
import {
  COMPUTER_STATE_WORDS,
  type ComputerStanding,
  computerStanding,
} from "@/lib/computers/state-words";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";

/** How often a computer on its way up is read again, until it is up. */
const STARTING_POLL_MS = 5_000;

/**
 * What the card says under each state's word, and the dot on its icon. The word itself is the one every place that
 * names a Bot computer's state uses (lib/computers/state-words.ts).
 */
const SAID: Record<ComputerStanding, { description: string; dot: string }> = {
  off: {
    description: "It starts when this Bot next needs it.",
    dot: "bg-muted-foreground",
  },
  paused: {
    description: "Nothing runs on it until you resume it.",
    dot: "bg-muted-foreground",
  },
  starting: {
    description: "It's on its way up. A first start takes about a minute.",
    dot: "animate-pulse bg-success motion-reduce:animate-none",
  },
  ready: {
    description: "It's ready for this Bot's work.",
    dot: "bg-success",
  },
  "in-use": {
    description: "This Bot is working on it.",
    dot: "bg-success",
  },
  waiting: {
    description: "This Bot asked you to take over.",
    dot: "bg-warning",
  },
  held: {
    description: "This Bot waits until you hand it back.",
    dot: "bg-warning",
  },
  unreachable: {
    description: "OpenBot can't reach this computer right now.",
    dot: "bg-destructive",
  },
  // The description is the server's reason when it gives one (`BotComputerState`).
  failed: {
    description: "It stopped each time it started.",
    dot: "bg-destructive",
  },
};

/**
 * The top of a Bot's Computer page: whether its computer is on, as one card. Before, the page began
 * with settings and never said whether the computer was asleep or awake.
 *
 * Read from the status route, which never wakes a computer, so opening this page doesn't start one.
 * Nothing is drawn where there are no computers for Bots, while the state is unread, when it can't be
 * read, or for a state a newer server sends that this app doesn't know.
 */
export function BotComputerState({ agentId }: { agentId: string }) {
  const noComputers = useNoBotComputers();
  const status = useQuery({
    ...computerStatusQueryOptions(agentId),
    enabled: noComputers === false,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.state === "starting" ? STARTING_POLL_MS : false,
  });
  const standing = computerStanding(status.data);
  if (noComputers !== false || !standing) return null;
  const shown = SAID[standing];
  return (
    <PageRows>
      <Item data-computer-state={status.data?.state} size="sm">
        <ItemMedia className="relative" variant="icon">
          <IconDeviceDesktop />
          <span
            aria-hidden="true"
            className={cn(
              "absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-card",
              shown.dot,
            )}
          />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{COMPUTER_STATE_WORDS[standing]}</ItemTitle>
          <ItemDescription>
            {status.data?.state === "failed" && status.data.reason
              ? status.data.reason
              : shown.description}
          </ItemDescription>
        </ItemContent>
      </Item>
    </PageRows>
  );
}
