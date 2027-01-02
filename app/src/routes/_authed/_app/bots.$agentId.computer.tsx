import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { BotBrowserSignIns } from "@/components/bot-profile/browser-sign-ins";
import { BotComputerState } from "@/components/bot-profile/computer-state";
import { ComputersPage } from "@/components/manage/computers-page";
import { WindowsComputerChoice } from "@/components/windows-computer/windows-computer-choice";
import { hostAccessQueryOptions } from "@/lib/computers/host-access";
import { toBotSettings } from "./-bot-settings-address";

/**
 * This Bot's Computer: what is this Bot's own of where it works. Its folders on this computer
 * (where OpenBot Desktop runs this OpenBot), the sites the person signed its browser in to, and its
 * own computer or browser for whoever may list computers. The Bot's page offers the row only where
 * one of those exists (`settings-rows.tsx`).
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/computer")({
  // In the new design: Computer settings, in Bot settings beside the Bot's chat.
  beforeLoad: ({ context, params }) =>
    toBotSettings(context.queryClient, params.agentId, "/computer"),
  component: ComputerPage,
});

function ComputerPage() {
  const { agentId } = Route.useParams();
  /*
   * An OpenBot on a server, OpenBot Cloud included, gives no Bot a folder, in the web or in OpenBot
   * Desktop connected to it: the page draws none there, so its description names none.
   */
  const noFolders = useQuery(hostAccessQueryOptions()).data?.desktop === false;
  return (
    <BotSubpage
      agentId={agentId}
      description={
        noFolders
          ? "Manage this Bot's browser and its computer."
          : "Choose the folders this Bot can read on this computer, and manage its browser."
      }
      title="Computer"
    >
      {(agent) => (
        <>
          <BotComputerState agentId={agent.id} />
          <WindowsComputerChoice agentId={agent.id} />
          <BotBrowserSignIns agentId={agent.id} />
          <ComputersPage agentId={agent.id} />
        </>
      )}
    </BotSubpage>
  );
}
