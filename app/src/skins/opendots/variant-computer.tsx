import { useQuery } from "@tanstack/react-query";
import {
  COMPUTER_PANEL,
  ComputerPanelActions,
} from "@/components/computer/redesign-computer";
import {
  type SidePanel,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { useDeletedHere } from "@/components/routines/routine-detail-missing";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { deleteAgentMutationKey } from "@/lib/agents/mutations";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { groupRoster } from "@/lib/agents/roster";
import { orderBots } from "@/lib/bots/order";
import { loadFailure } from "@/lib/load-failure";
import { lazyPanelView } from "@/components/redesign-shell/side-panel/lazy-view";

// The computer's screen loads when the panel may be opened, not with the top bar (lazy-view.ts).
const ComputerViewPanel = lazyPanelView(
  () => import("@/components/computer/computer-panel"),
  "ComputerViewPanel",
);

/**
 * OPENDOTS' COMPUTER IN THE NEW DESIGN: the top bar's computer toggle opens a Bot's computer in the
 * new design's side panel, as the new design's own computer button does (redesign-computer.tsx): the
 * same panel name, so a Bot's request card in the conversation knows the computer is open, and the
 * same head buttons (its settings, Expand). What OpenDots adds is its "Computer for" picker, so the
 * toggle works on any page, starting on the Bot the page is about, else the first Bot.
 */

/** The Bots in OpenDots' order: pinned and assigned first, then the person's own, then shared. */
export function dotOrder(agents: readonly AgentProfile[]): AgentProfile[] {
  const roster = groupRoster(orderBots(agents));
  return [
    ...roster.pinned,
    ...roster.yours,
    ...roster.shared,
    ...roster.included,
  ];
}

/** Open `botId`'s computer in the side panel, or the panel's note when there is no Bot. */
export function openDotsComputer(
  panel: Pick<SidePanel, "open">,
  botId: string | undefined,
  chat: string | null,
) {
  panel.open(
    { name: COMPUTER_PANEL, view: null, chat, bot: botId ?? null },
    "Computer",
    <DotsComputer botId={botId} chat={chat} key={botId ?? "none"} />,
    botId ? { actions: <ComputerPanelActions botId={botId} /> } : {},
  );
}

/**
 * One Bot's computer, not drawn from the moment a delete of that Bot is on its way, so its polls
 * never ask about a Bot that is gone (as today's OpenDots pane does).
 */
function BotComputer({ botId, name }: { botId: string; name: string }) {
  const deleted = useDeletedHere<string>(
    deleteAgentMutationKey,
    (id) => id === botId,
  );
  if (deleted) return null;
  return <ComputerViewPanel agentId={botId} name={name} />;
}

function DotsComputer({
  botId,
  chat,
}: {
  botId: string | undefined;
  chat: string | null;
}) {
  const panel = useSidePanel();
  const agents = useQuery(agentListQueryOptions());
  if (agents.isPending) return null;
  if (agents.data === undefined)
    // A roster that failed to load is said, never drawn as having no Bot.
    return (
      <p className="px-4 py-3.5 text-[13px] text-destructive" role="alert">
        {loadFailure(
          agents.error,
          "Couldn't load your Bots. Try again in a moment.",
        )}
      </p>
    );
  const bots = dotOrder(agents.data);
  const bot = bots.find((agent) => agent.id === botId) ?? bots[0];
  if (!bot)
    return (
      <p className="px-4 py-3.5 text-[13px] text-muted-foreground">
        Create a Bot to give it a computer.
      </p>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-opendots-computer="">
      {bots.length > 1 ? (
        <div className="flex items-center gap-2 px-4 pt-2.5 text-[13px] text-muted-foreground">
          <span>Computer for</span>
          <Select
            onValueChange={(value) => {
              if (typeof value === "string" && value !== bot.id)
                openDotsComputer(panel, value, chat);
            }}
            value={bot.id}
          >
            <SelectTrigger
              aria-label="Select Bot computer"
              className="h-7 border-0 bg-transparent px-1.5 text-[13px] text-foreground shadow-none dark:bg-transparent"
              size="sm"
            >
              <SelectValue>{bot.name}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {bots.map((agent) => (
                <SelectItem key={agent.id} value={agent.id}>
                  {agent.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <BotComputer botId={bot.id} name={bot.name} />
    </div>
  );
}
