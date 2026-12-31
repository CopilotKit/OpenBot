import { useNavigate } from "@tanstack/react-router";
import { BotMaker } from "@/components/bots/bot-maker";
import { closeBotMaker, useBotMakerRequest } from "@/lib/bot-maker";

/**
 * New Bot for the whole app, opened from anywhere with `openBotMaker` (a Bot's Duplicate, the + that
 * makes a Bot), mounted once in the app's frame. Made, it takes the person to the new Bot.
 */
export function BotMakerHost() {
  const request = useBotMakerRequest();
  const navigate = useNavigate();
  return (
    <BotMaker
      copyFrom={request?.copyFrom}
      key={request?.key ?? 0}
      onClose={closeBotMaker}
      onCreated={(agentId) =>
        void navigate({
          params: { agentId },
          search: {},
          to: "/bots/$agentId",
        })
      }
      open={request !== null}
      opener={request?.opener}
      template={request?.template}
    />
  );
}
