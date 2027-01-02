import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import { agentQueryOptions } from "@/lib/agents/queries";
import { useOffersWindowsComputers } from "@/lib/deployment/queries";
import { windowsComputerQueryOptions } from "@/lib/windows-computer/queries";
import { queryClient } from "@/query-client";

/**
 * The choice itself, for this section and for Computer settings in the new design: null where Windows computers are
 * off (the deployment says there are none, or the caller's Windows computer can't be read) or the Bot is unread.
 * `choose` saves the computer alone.
 */
export function useWindowsComputerChoice(agentId: string) {
  // Asked only where there may be one: where the deployment says there are none, the read is a 404 on every open.
  const offered = useOffersWindowsComputers();
  const computer = useQuery({
    ...windowsComputerQueryOptions(),
    enabled: offered === true,
  });
  const bot = useQuery(agentQueryOptions(agentId));
  const update = useMutation(updateAgentMutationOptions(queryClient));
  if (!computer.data || !bot.data) return null;
  const profile = bot.data;
  return {
    profile,
    onWindows: profile.computer === "windows",
    update,
    choose: (windows: boolean) =>
      // The computer alone: every other field stays as the server has it.
      update.mutate({
        agentId,
        input: { computer: windows ? "windows" : "browser" },
      }),
  };
}

/**
 * Whether this Bot works on a Windows computer instead of its browser computer (Bot.computer): the Windows computer
 * of the person it works for, whoever that is.
 *
 * Shown wherever Windows computers are on (the caller's Windows computer can be read). Off by default, and one
 * computer at a time, as Sam put it: most work needs only the browser. The words and the place are placeholders until
 * Guido's UX for choosing a computer.
 */
export function WindowsComputerChoice({ agentId }: { agentId: string }) {
  const choice = useWindowsComputerChoice(agentId);
  if (!choice) return null;
  const { onWindows, profile, update, choose } = choice;
  return (
    <PageSection title="Windows computer">
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Work on your Windows computer</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {update.error
                ? update.error.message
                : onWindows
                  ? "This Bot uses your Windows computer instead of its browser. "
                  : "This Bot uses its browser. Turn this on to have it use your Windows computer instead. "}
              <Link
                className="underline underline-offset-4"
                to="/windows-computer"
              >
                Open your Windows computer
              </Link>
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Work on your Windows computer"
              checked={onWindows}
              disabled={update.isPending || !profile.canManage}
              onCheckedChange={choose}
            />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
